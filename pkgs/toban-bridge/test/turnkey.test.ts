import {
  type Address,
  custom,
  decodeFunctionData,
  type Hex,
  hexToBigInt,
  hexToString,
  keccak256,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { beforeAll, describe, expect, it } from "vitest";
import { NotSentError, viemChain } from "../src/chain";
import type { SyncConfig } from "../src/config";
import {
  rsToDerHex,
  STAMP_SCHEME,
  signTransaction,
  type TurnkeyConfig,
  TurnkeyError,
  turnkeyAccount,
} from "../src/signer/turnkey";

const TURNKEY = "https://turnkey.test";
/** The wallet inside the fake Turnkey (secp256k1). */
const wallet = privateKeyToAccount(generatePrivateKey());

const hex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromB64Url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );

/** A P-256 API key pair in the CLI's form: 64-hex scalar, compressed public key. */
let apiKey: { pub: CryptoKey; publicHex: string; privateHex: string };
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  );
  const y = raw[64] ?? 0;
  apiKey = {
    pub: pair.publicKey,
    publicHex: `${y & 1 ? "03" : "02"}${hex(raw.slice(1, 33))}`,
    privateHex: hex(fromB64Url(jwk.d ?? "")),
  };
});

const config = (): TurnkeyConfig => ({
  apiBaseUrl: TURNKEY,
  organizationId: "org-test",
  signWith: wallet.address,
  apiPublicKey: apiKey.publicHex,
  apiPrivateKey: apiKey.privateHex,
});

/** DER ECDSA signature → raw r‖s (WebCrypto's form). */
function derToRs(derHex: string): Uint8Array<ArrayBuffer> {
  const der = Uint8Array.from(derHex.match(/../g) ?? [], (b) =>
    Number.parseInt(b, 16),
  );
  const out = new Uint8Array(64);
  let i = 2;
  for (const at of [0, 32]) {
    const len = der[i + 1] ?? 0;
    const int = der.slice(i + 2, i + 2 + len);
    const trimmed = int.length > 32 ? int.slice(int.length - 32) : int;
    out.set(trimmed, at + 32 - trimmed.length);
    i += 2 + len;
  }
  return out;
}

type Call = { url: string; body: Record<string, unknown>; stamp: unknown };

/**
 * Turnkey's sign_transaction as far as the bridge sees it: checks the stamp
 * against the API key, then either signs with `wallet` or answers like the
 * policy engine refusing (`deny`).
 */
function fakeTurnkey(opts: { deny?: boolean; status?: string } = {}) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const header = (init.headers as Record<string, string>)["X-Stamp"] ?? "";
    expect(header).toMatch(/^[A-Za-z0-9_-]+$/);
    const stamp = JSON.parse(new TextDecoder().decode(fromB64Url(header)));
    calls.push({ url, body, stamp });
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      apiKey.pub,
      derToRs(stamp.signature),
      new TextEncoder().encode(String(init.body)),
    );
    if (!valid || stamp.publicKey !== apiKey.publicHex)
      return new Response('{"message":"bad stamp"}', { status: 401 });
    if (opts.deny)
      return new Response(
        '{"code":7,"message":"No policies evaluated to outcome: Allow"}',
        { status: 403 },
      );
    if (opts.status)
      return Response.json({ activity: { status: opts.status } });
    const unsigned = `0x${body.parameters.unsignedTransaction}` as Hex;
    const signed = await wallet.signTransaction(parseTransaction(unsigned));
    return Response.json({
      activity: {
        status: "ACTIVITY_STATUS_COMPLETED",
        result: {
          signTransactionResult: { signedTransaction: signed.slice(2) },
        },
      },
    });
  };
  return { calls, fetch };
}

const TX = {
  chainId: 8453,
  to: `0x${"22".repeat(20)}` as Address,
  value: 0n,
  nonce: 7,
  maxFeePerGas: 1_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  gas: 100_000n,
  data: "0xf242432a" as Hex,
  type: "eip1559" as const,
};

describe("the stamp", () => {
  it("is base64url JSON {publicKey, scheme, signature} over the exact body", async () => {
    const tk = fakeTurnkey();
    await signTransaction(config(), "0x02c0", tk.fetch).catch(() => {});
    const [call] = tk.calls;
    expect(call?.url).toBe(`${TURNKEY}/public/v1/submit/sign_transaction`);
    expect(call?.stamp).toEqual({
      publicKey: apiKey.publicHex,
      scheme: STAMP_SCHEME,
      signature: expect.stringMatching(/^30[0-9a-f]+$/),
    });
  });

  it("DER-encodes r and s, padding a high bit", () => {
    const rs = new Uint8Array(64);
    rs[0] = 0x80;
    rs[31] = 1;
    rs[63] = 2; // s = 2: leading zeros dropped
    expect(rsToDerHex(rs)).toBe(`3026022100${"80"}${"00".repeat(30)}01020102`);
  });
});

describe("signTransaction", () => {
  it("asks for ACTIVITY_TYPE_SIGN_TRANSACTION_V2 and returns the signed tx", async () => {
    const tk = fakeTurnkey();
    const account = turnkeyAccount(config(), tk.fetch);
    const signed = await account.signTransaction(TX);
    expect(
      await recoverTransactionAddress({
        serializedTransaction: signed as `0x02${string}`,
      }),
    ).toBe(wallet.address);
    expect(tk.calls).toHaveLength(1);
    expect(tk.calls[0]?.body).toMatchObject({
      type: "ACTIVITY_TYPE_SIGN_TRANSACTION_V2",
      organizationId: "org-test",
      timestampMs: expect.stringMatching(/^\d+$/),
      parameters: {
        signWith: wallet.address,
        type: "TRANSACTION_TYPE_ETHEREUM",
        unsignedTransaction: expect.stringMatching(/^02[0-9a-f]+$/),
      },
    });
  });

  it("never asks Turnkey to sign a raw payload", async () => {
    const tk = fakeTurnkey();
    const account = turnkeyAccount(config(), tk.fetch);
    await expect(account.signMessage({ message: "hi" })).rejects.toThrow(
      TurnkeyError,
    );
    await expect(
      account.signTypedData({
        domain: {},
        types: { M: [{ name: "a", type: "uint256" }] },
        primaryType: "M",
        message: { a: 1n },
      }),
    ).rejects.toThrow(TurnkeyError);
    expect(tk.calls).toHaveLength(0);
  });

  it("turns a refusal, a pending activity or a network error into TurnkeyError", async () => {
    const denied = signTransaction(
      config(),
      "0x02c0",
      fakeTurnkey({ deny: true }).fetch,
    );
    await expect(denied).rejects.toThrow(TurnkeyError);
    await expect(denied).rejects.toThrow(/403.*No policies evaluated/);
    await expect(
      signTransaction(
        config(),
        "0x02c0",
        fakeTurnkey({ status: "ACTIVITY_STATUS_CONSENSUS_NEEDED" }).fetch,
      ),
    ).rejects.toThrow(/CONSENSUS_NEEDED/);
    await expect(
      signTransaction(config(), "0x02c0", async () => {
        throw new Error("connection reset");
      }),
    ).rejects.toThrow(TurnkeyError);
  });
});

/** Just enough of an Ethereum node for viem's simulate → sign → send → receipt. */
function fakeNode(fail: { estimate?: boolean; send?: boolean } = {}) {
  const sent: Hex[] = [];
  const methods: string[] = [];
  const calls: { to: Address; data: Hex }[] = [];
  const transport = custom({
    async request({ method, params }: { method: string; params?: unknown }) {
      methods.push(method);
      const p = (params ?? []) as unknown[];
      switch (method) {
        case "eth_chainId":
          return "0x2105";
        case "eth_call": {
          calls.push(p[0] as { to: Address; data: Hex });
          return `0x${(1234).toString(16).padStart(64, "0")}`; // balanceOf; ignored by safeTransferFrom
        }
        case "eth_getTransactionCount":
          return "0x3";
        case "eth_estimateGas":
          if (fail.estimate) throw new Error("insufficient funds for gas");
          return "0x5208";
        case "eth_maxPriorityFeePerGas":
        case "eth_gasPrice":
          return "0x3b9aca00";
        case "eth_blockNumber":
          return "0x10";
        case "eth_getBlockByNumber":
          return {
            number: "0x10",
            hash: `0x${"ab".repeat(32)}`,
            baseFeePerGas: "0x3b9aca00",
            timestamp: "0x1",
            transactions: [],
          };
        case "eth_sendRawTransaction": {
          if (fail.send) throw new Error("request timed out");
          const raw = p[0] as Hex;
          sent.push(raw);
          return keccak256(raw);
        }
        case "eth_getTransactionReceipt": {
          const hash = p[0] as Hex;
          return {
            transactionHash: hash,
            blockHash: `0x${"ab".repeat(32)}`,
            blockNumber: "0x10",
            status: "0x1",
            logs: [],
            gasUsed: "0x5208",
            cumulativeGasUsed: "0x5208",
            effectiveGasPrice: "0x3b9aca00",
            transactionIndex: "0x0",
            type: "0x2",
            from: wallet.address,
            to: `0x${"3".repeat(40)}`,
            contractAddress: null,
            logsBloom: `0x${"00".repeat(256)}`,
          };
        }
        case "eth_getTransactionByHash":
          return null;
        default:
          throw new Error(`fake node: ${method}`);
      }
    },
  });
  return { sent, methods, calls, transport };
}

const MODULE: Address = `0x${"d".repeat(40)}`;
const HAT_ID =
  0x0000000100020003000000000000000000000000000000000000000000000000n;

const chainConfig = (): SyncConfig["chain"] => ({
  chainId: 8453,
  rpcUrl: "http://rpc.test",
  signer: config(),
  shareModule: MODULE,
  shareHatId: HAT_ID,
});

const TRANSFER = {
  to: `0x${"e".repeat(40)}` as Address,
  amount: 100n,
  data: "https://catalog.test/dataset/x",
};

/** `getTokenId(hatId, wearer)` = keccak256(abi.encodePacked(uint256, address)), spelled out. */
const tokenIdOf = (hatId: bigint, wearer: Address) =>
  hexToBigInt(
    keccak256(
      `0x${hatId.toString(16).padStart(64, "0")}${wearer.slice(2).toLowerCase()}`,
    ),
  );

const SHARES = parseAbi([
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
]);

describe("viemChain with Turnkey", () => {
  it("is the Turnkey wallet: writes signed there, sent to the RPC", async () => {
    const tk = fakeTurnkey();
    const node = fakeNode();
    const chain = viemChain(chainConfig(), {
      fetch: tk.fetch,
      transport: node.transport,
    });
    expect(chain.bridge).toBe(wallet.address);

    expect(chain.shareTokenId).toBe(tokenIdOf(HAT_ID, wallet.address));

    const hash = await chain.transferShare(TRANSFER);
    expect(node.sent).toHaveLength(1);
    const raw = node.sent[0] as `0x02${string}`;
    expect(hash).toBe(keccak256(raw));
    expect(
      await recoverTransactionAddress({ serializedTransaction: raw }),
    ).toBe(wallet.address);
    const tx = parseTransaction(raw);
    expect(tx.chainId).toBe(8453);
    expect(tx.to?.toLowerCase()).toBe(MODULE);
    expect(tx.data?.slice(0, 10)).toBe("0xf242432a"); // safeTransferFrom, the policy's only selector
    const call = decodeFunctionData({ abi: SHARES, data: tx.data as Hex });
    expect(call.functionName).toBe("safeTransferFrom");
    const [from, to, id, amount, data] = call.args as [
      Address,
      Address,
      bigint,
      bigint,
      Hex,
    ];
    expect(from).toBe(wallet.address);
    expect(to.toLowerCase()).toBe(TRANSFER.to);
    expect(id).toBe(tokenIdOf(HAT_ID, wallet.address));
    expect(amount).toBe(100n);
    expect(hexToString(data)).toBe(TRANSFER.data);
    expect(tk.calls.map((c) => c.body.type)).toEqual([
      "ACTIVITY_TYPE_SIGN_TRANSACTION_V2",
    ]);
    // The simulation ran on the RPC before Turnkey was asked.
    expect(node.methods.indexOf("eth_call")).toBeLessThan(
      node.methods.indexOf("eth_sendRawTransaction"),
    );
  });

  it("reads and simulates without Turnkey", async () => {
    const tk = fakeTurnkey();
    const node = fakeNode();
    const chain = viemChain(chainConfig(), {
      fetch: tk.fetch,
      transport: node.transport,
    });
    expect(await chain.shareBalance()).toBe(1234n);
    const read = decodeFunctionData({ abi: SHARES, data: node.calls[0].data });
    expect(node.calls[0].to.toLowerCase()).toBe(MODULE);
    expect(read).toEqual({
      functionName: "balanceOf",
      args: [wallet.address, tokenIdOf(HAT_ID, wallet.address)],
    });
    await chain.checkTransfer(TRANSFER);
    expect(tk.calls).toHaveLength(0);
    expect(node.sent).toHaveLength(0);
  });

  it("turns a policy refusal into NotSentError, with nothing broadcast", async () => {
    const tk = fakeTurnkey({ deny: true });
    const node = fakeNode();
    const chain = viemChain(chainConfig(), {
      fetch: tk.fetch,
      transport: node.transport,
    });
    const sent = chain.transferShare(TRANSFER);
    await expect(sent).rejects.toBeInstanceOf(NotSentError);
    await expect(sent).rejects.toThrow(/No policies evaluated/);
    expect(tk.calls).toHaveLength(1);
    expect(node.sent).toHaveLength(0);
  });

  it("is NotSentError when it fails before signing (e.g. no gas yet)", async () => {
    const tk = fakeTurnkey();
    const node = fakeNode({ estimate: true });
    const chain = viemChain(chainConfig(), {
      fetch: tk.fetch,
      transport: node.transport,
    });
    await expect(chain.transferShare(TRANSFER)).rejects.toBeInstanceOf(
      NotSentError,
    );
    expect(tk.calls).toHaveLength(0);
  });

  it("is not NotSentError once Turnkey has signed (the send may have arrived)", async () => {
    const tk = fakeTurnkey();
    const node = fakeNode({ send: true });
    const chain = viemChain(chainConfig(), {
      fetch: tk.fetch,
      transport: node.transport,
    });
    const sent = chain.transferShare(TRANSFER);
    await expect(sent).rejects.toThrow();
    await expect(sent).rejects.not.toBeInstanceOf(NotSentError);
    expect(tk.calls).toHaveLength(1);
  });
});
