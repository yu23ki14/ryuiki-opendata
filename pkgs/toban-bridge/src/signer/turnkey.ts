/**
 * The bridge's signer: a viem account whose key lives in Turnkey's enclave.
 *
 * Ported from hackdays-io/toban `pkgs/extensions/discord-bot/src/signer/turnkey.ts`
 * (MIT License, Copyright (c) 2024 Hackdays), trimmed to what the bridge uses:
 * only `sign_transaction`, and the stamper key only as the 64-hex scalar the
 * Turnkey CLI writes.
 *
 * Turnkey authenticates a request by its `X-Stamp` header: the exact JSON body
 * signed with the stamper's P-256 key (ECDSA, SHA-256, DER), wrapped as
 * base64url(JSON{ publicKey, scheme, signature }). WebCrypto does it, so no
 * Turnkey SDK is bundled.
 *
 * Only `ACTIVITY_TYPE_SIGN_TRANSACTION_V2` is used: Turnkey parses the
 * transaction inside the enclave, so the policy can check `eth.tx.*` (chain,
 * value, selector) before it signs — see `turnkey/policy.json`. Raw-payload
 * signing (what `signMessage`/`signTypedData` would need) shows Turnkey only a
 * hash; the policy refuses it, and this account refuses it before asking.
 */

/*
 * The ported parts are under this licence:
 *
 * MIT License
 *
 * Copyright (c) 2024 Hackdays
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

import type { Address, Hex, LocalAccount } from "viem";
import { serializeTransaction } from "viem";
import { toAccount } from "viem/accounts";

export type TurnkeyConfig = {
  /** e.g. https://api.turnkey.com (no trailing slash). */
  apiBaseUrl: string;
  organizationId: string;
  /** The wallet account that signs: the bridge's on-chain address. */
  signWith: Address;
  /** Compressed P-256 public key of the API key (66 hex). */
  apiPublicKey: string;
  /** Its private scalar (64 hex, without the CLI's `:p256`). */
  apiPrivateKey: string;
};

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** Turnkey did not sign (refused by the policy, or the call failed): nothing was broadcast. */
export class TurnkeyError extends Error {
  // A plain field, not a parameter property: scripts/ run this file with
  // Node's type stripping, which rejects parameter properties.
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "TurnkeyError";
    this.status = status;
  }
}

export const STAMP_SCHEME = "SIGNATURE_SCHEME_TK_API_P256";

const hexToBytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16));

const bytesToHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

function base64Url(s: string): string {
  let bin = "";
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * A P-256 private scalar as PKCS#8 DER: the fixed prefix every P-256 PKCS#8
 * shares (no public key part), then the 32 bytes.
 */
function p256Pkcs8(scalar: Uint8Array): Uint8Array<ArrayBuffer> {
  const prefix = [
    0x30, 0x41, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48,
    0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03,
    0x01, 0x07, 0x04, 0x27, 0x30, 0x25, 0x02, 0x01, 0x01, 0x04, 0x20,
  ];
  const out = new Uint8Array(prefix.length + 32);
  out.set(prefix, 0);
  out.set(scalar, prefix.length);
  return out;
}

/** WebCrypto signs as raw r‖s; Turnkey wants the DER SEQUENCE, lowercase hex. */
export function rsToDerHex(rs: Uint8Array): string {
  if (rs.length !== 64)
    throw new Error(`unexpected P-256 signature length ${rs.length}`);
  const integer = (v: Uint8Array) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i += 1;
    const body = v.slice(i);
    // DER INTEGER is signed: a high first bit needs a 0x00 in front.
    const pad = (body[0] ?? 0) & 0x80 ? [0] : [];
    return [0x02, body.length + pad.length, ...pad, ...body];
  };
  const r = integer(rs.slice(0, 32));
  const s = integer(rs.slice(32));
  return bytesToHex(Uint8Array.from([0x30, r.length + s.length, ...r, ...s]));
}

/** The `X-Stamp` header value for `body`. */
export async function stamp(
  apiPrivateKey: string,
  apiPublicKey: string,
  body: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    p256Pkcs8(hexToBytes(apiPrivateKey)),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const rs = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      new TextEncoder().encode(body),
    ),
  );
  return base64Url(
    JSON.stringify({
      publicKey: apiPublicKey,
      scheme: STAMP_SCHEME,
      signature: rsToDerHex(rs),
    }),
  );
}

/** Turnkey's error bodies can be long; keep the log line short. */
const brief = (s: string) => (s.length > 300 ? `${s.slice(0, 300)}…` : s);

/**
 * `POST /public/v1/submit/sign_transaction`. Turnkey takes and returns hex
 * without `0x`; the result is the signed transaction viem broadcasts as is.
 * Anything but a completed activity with a signed transaction is a
 * `TurnkeyError` (a policy denial is a 403 "No policies evaluated to outcome:
 * Allow", or an activity left waiting for consensus).
 */
export async function signTransaction(
  c: TurnkeyConfig,
  unsignedTransaction: Hex,
  fetchFn: Fetch = (input, init) => fetch(input, init),
): Promise<Hex> {
  const body = JSON.stringify({
    type: "ACTIVITY_TYPE_SIGN_TRANSACTION_V2",
    timestampMs: Date.now().toString(),
    organizationId: c.organizationId,
    parameters: {
      signWith: c.signWith,
      type: "TRANSACTION_TYPE_ETHEREUM",
      unsignedTransaction: unsignedTransaction.replace(/^0x/, ""),
    },
  });
  let res: Response;
  try {
    res = await fetchFn(`${c.apiBaseUrl}/public/v1/submit/sign_transaction`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Stamp": await stamp(c.apiPrivateKey, c.apiPublicKey, body),
      },
      body,
    });
  } catch (e) {
    throw new TurnkeyError(
      `Turnkey sign_transaction: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!res.ok)
    throw new TurnkeyError(
      `Turnkey sign_transaction ${res.status}: ${brief(await res.text())}`,
      res.status,
    );
  const json = (await res.json().catch(() => null)) as {
    activity?: {
      status?: string;
      result?: { signTransactionResult?: { signedTransaction?: string } };
    };
  } | null;
  const activity = json?.activity;
  if (activity?.status && activity.status !== "ACTIVITY_STATUS_COMPLETED")
    throw new TurnkeyError(`Turnkey sign_transaction: ${activity.status}`);
  const signed = activity?.result?.signTransactionResult?.signedTransaction;
  if (!signed) throw new TurnkeyError("Turnkey sign_transaction: no result");
  return `0x${signed.replace(/^0x/, "")}`;
}

/**
 * A viem `LocalAccount` for `createWalletClient`: `writeContract` serializes
 * the unsigned transaction, Turnkey signs it, viem broadcasts it. `onSigned`
 * runs once Turnkey has returned a signature: before that, nothing can have
 * been broadcast.
 */
export function turnkeyAccount(
  c: TurnkeyConfig,
  fetchFn?: Fetch,
  onSigned?: () => void,
): LocalAccount {
  const refuse = async (): Promise<Hex> => {
    throw new TurnkeyError(
      "only sign_transaction is allowed (turnkey/policy.json)",
    );
  };
  return toAccount({
    address: c.signWith,
    signMessage: refuse,
    signTypedData: refuse,
    async signTransaction(tx, opts) {
      const serializer = opts?.serializer ?? serializeTransaction;
      const signed = await signTransaction(c, await serializer(tx), fetchFn);
      onSigned?.();
      return signed;
    },
  });
}
