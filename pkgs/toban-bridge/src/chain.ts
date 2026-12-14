/**
 * The on-chain calls the bridge makes, behind an interface so tests run
 * without a chain. Contract shape is hackdays-io/toban `pkgs/contract`
 * `HatsFractionTokenModule` (ERC-1155 role shares, token id
 * `getTokenId(hatId, wearer)` = `keccak256(abi.encodePacked(hatId, wearer))`).
 * An admin puts the "データ管理者" role hat on the bridge's wallet and issues
 * its shares; the bridge only transfers its own shares
 * (`safeTransferFrom(bridge, to, tokenId, amount, data)`) to contributors
 * (#66). It mints nothing and puts no hat on anyone.
 *
 * Writes are signed by the Turnkey wallet (`src/signer/turnkey.ts`, policy in
 * `turnkey/policy.json`); reads and simulations go to the RPC.
 */

import {
  type Address,
  createPublicClient,
  createWalletClient,
  defineChain,
  encodePacked,
  type Hex,
  hexToBigInt,
  http,
  keccak256,
  parseAbi,
  stringToHex,
  type Transport,
} from "viem";
import type { SyncConfig } from "./config";
import { TurnkeyError, turnkeyAccount } from "./signer/turnkey";

/** Shares of the bridge's role, sent from the bridge to `to`. */
export type ShareTransfer = {
  to: Address;
  amount: bigint;
  /** Passed to the receiver as `data` (UTF-8): the dataset's URL. */
  data: string;
};

/** The transaction was never broadcast (e.g. the simulation reverted): safe to retry. */
export class NotSentError extends Error {}

export interface Chain {
  readonly chainId: number;
  /** The bridge's own address: the wearer of the share role, and the sender. */
  readonly bridge: Address;
  /** The bridge's share token: `getTokenId(SHARE_HAT_ID, bridge)`. */
  readonly shareTokenId: bigint;
  /** The bridge's own balance of its share token. */
  shareBalance(): Promise<bigint>;
  /** Simulates `transferShare` only: throws `NotSentError` when it would revert. */
  checkTransfer(t: ShareTransfer): Promise<void>;
  /** Throws `NotSentError` when nothing reached the chain. */
  transferShare(t: ShareTransfer): Promise<Hex>;
}

/** `HatsFractionTokenModule.getTokenId(hatId, wearer)`, computed locally. */
export function shareTokenId(hatId: bigint, wearer: Address): bigint {
  return hexToBigInt(
    keccak256(encodePacked(["uint256", "address"], [hatId, wearer])),
  );
}

// Only the plain ERC-1155 balanceOf: the module's 3-argument overload returns
// the default supply for a wearer who is not yet a recipient.
const SHARES_ABI = parseAbi([
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
]);

export type ChainOptions = {
  /** For Turnkey's API (tests pass a fake). */
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  /** Instead of `http(rpcUrl)` (tests pass a fake node). */
  transport?: Transport;
};

export function viemChain(c: SyncConfig["chain"], o: ChainOptions = {}): Chain {
  const chain = defineChain({
    id: c.chainId,
    name: `chain-${c.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [c.rpcUrl] } },
  });
  // Set once Turnkey returns a signature: after that, a failure may follow a broadcast.
  let signed = false;
  const account = turnkeyAccount(c.signer, o.fetch, () => {
    signed = true;
  });
  const transport = o.transport ?? http(c.rpcUrl);
  const pub = createPublicClient({ chain, transport });
  const wallet = createWalletClient({ chain, transport, account });

  const tokenId = shareTokenId(c.shareHatId, account.address);
  const transferCall = (t: ShareTransfer) =>
    ({
      address: c.shareModule,
      abi: SHARES_ABI,
      functionName: "safeTransferFrom",
      args: [account.address, t.to, tokenId, t.amount, stringToHex(t.data)],
    }) as const;

  async function simulate(req: Parameters<typeof pub.simulateContract>[0]) {
    try {
      return (await pub.simulateContract({ ...req, account })).request;
    } catch (e) {
      throw new NotSentError(errorText(e), { cause: e });
    }
  }

  /**
   * Simulate first (a revert throws with its reason), sign, send, wait for
   * success. Anything that fails before Turnkey returns a signature — the
   * simulation, gas estimation (e.g. no ETH yet), a refused signature
   * (Turnkey's policy) — is `NotSentError`: nothing was broadcast. A send
   * that throws after signing may still have reached the node (e.g. a
   * timeout), so it is not. Calls run one at a time (the sync is sequential).
   */
  async function send(req: Parameters<typeof pub.simulateContract>[0]) {
    const request = await simulate(req);
    signed = false;
    let hash: Hex;
    try {
      hash = await wallet.writeContract(request);
    } catch (e) {
      if (!signed)
        throw new NotSentError(signingError(e)?.message ?? errorText(e), {
          cause: e,
        });
      throw e;
    }
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`tx ${hash} reverted`);
    return hash;
  }

  return {
    chainId: c.chainId,
    bridge: account.address,
    shareTokenId: tokenId,
    shareBalance: () =>
      pub.readContract({
        address: c.shareModule,
        abi: SHARES_ABI,
        functionName: "balanceOf",
        args: [account.address, tokenId],
      }),
    checkTransfer: async (t) => {
      await simulate(transferCall(t));
    },
    transferShare: (t) => send(transferCall(t)),
  };
}

/** The Turnkey failure behind an error viem wrapped, if that is what it was. */
function signingError(e: unknown): TurnkeyError | undefined {
  for (let x = e, i = 0; x && i < 10; i += 1) {
    if (x instanceof TurnkeyError) return x;
    x = (x as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * An error's text without its details: viem's full `message` repeats the
 * request, including the RPC URL (which often carries an API key).
 */
export function errorText(e: unknown): string {
  if (e && typeof e === "object" && "shortMessage" in e)
    return String((e as { shortMessage: unknown }).shortMessage);
  return e instanceof Error ? e.message : String(e);
}
