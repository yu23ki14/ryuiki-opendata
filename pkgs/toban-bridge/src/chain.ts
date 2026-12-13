/**
 * The three on-chain calls the bridge makes, behind an interface so tests run
 * without a chain. Contract shapes are hackdays-io/toban `pkgs/contract`:
 * `Hats.isWearerOfHat`, `HatsTimeFrameModule.mintHat(hatId, wearer, time)`
 * (the bridge's wallet needs the workspace's `minterHat`), and
 * `ThanksToken.mintFrom(from, to, value, relatedRoles, data)` (needs `from`'s
 * `approveMint` to the bridge's wallet).
 *
 * Writes are signed by the Turnkey wallet (`src/signer/turnkey.ts`, policy in
 * `turnkey/policy.json`); reads and simulations go to the RPC.
 */

import {
  type Address,
  createPublicClient,
  createWalletClient,
  defineChain,
  type Hex,
  http,
  parseAbi,
  stringToHex,
  type Transport,
} from "viem";
import type { SyncConfig } from "./config";
import { TurnkeyError, turnkeyAccount } from "./signer/turnkey";

export type MintThanks = {
  token: Address;
  from: Address;
  to: Address;
  value: bigint;
  relatedRoles: { hatId: bigint; wearer: Address }[];
  /** Stored on-chain (subgraph `MintThanksToken.data`) as UTF-8. */
  data: string;
};

/** The transaction was never broadcast (e.g. the simulation reverted): safe to retry. */
export class NotSentError extends Error {}

export interface Chain {
  readonly chainId: number;
  /** The bridge's own address (THX may not be minted to it). */
  readonly bridge: Address;
  isWearerOfHat(wearer: Address, hatId: bigint): Promise<boolean>;
  mintHat(hatId: bigint, wearer: Address): Promise<Hex>;
  /** Simulates `mintThanks` only: throws `NotSentError` when it would revert. */
  checkThanks(m: MintThanks): Promise<void>;
  /** Throws `NotSentError` when nothing reached the chain. */
  mintThanks(m: MintThanks): Promise<Hex>;
}

const HATS_ABI = parseAbi([
  "function isWearerOfHat(address _user, uint256 _hatId) view returns (bool)",
]);
const TIME_FRAME_ABI = parseAbi([
  "function mintHat(uint256 hatId, address wearer, uint256 time)",
]);
const THANKS_ABI = parseAbi([
  "struct RelatedRole { uint256 hatId; address wearer; }",
  "function mintFrom(address from, address to, uint256 value, RelatedRole[] relatedRoles, bytes data) returns (bool)",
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
  const account = turnkeyAccount(c.signer, o.fetch);
  const transport = o.transport ?? http(c.rpcUrl);
  const pub = createPublicClient({ chain, transport });
  const wallet = createWalletClient({ chain, transport, account });

  const thanksCall = (m: MintThanks) =>
    ({
      address: m.token,
      abi: THANKS_ABI,
      functionName: "mintFrom",
      args: [m.from, m.to, m.value, m.relatedRoles, stringToHex(m.data)],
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
   * success. A failed simulation or a refused signature (Turnkey's policy) is
   * `NotSentError`: nothing was broadcast. A send that throws may still have
   * reached the node (e.g. a timeout), so it is not.
   */
  async function send(req: Parameters<typeof pub.simulateContract>[0]) {
    const request = await simulate(req);
    let hash: Hex;
    try {
      hash = await wallet.writeContract(request);
    } catch (e) {
      const refused = signingError(e);
      if (refused) throw new NotSentError(refused.message, { cause: e });
      throw e;
    }
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`tx ${hash} reverted`);
    return hash;
  }

  return {
    chainId: c.chainId,
    bridge: account.address,
    isWearerOfHat: (wearer, hatId) =>
      pub.readContract({
        address: c.hatsAddress,
        abi: HATS_ABI,
        functionName: "isWearerOfHat",
        args: [wearer, hatId],
      }),
    mintHat: (hatId, wearer) =>
      send({
        address: c.timeFrameModuleAddress,
        abi: TIME_FRAME_ABI,
        functionName: "mintHat",
        args: [hatId, wearer, 0n],
      }),
    checkThanks: async (m) => {
      await simulate(thanksCall(m));
    },
    mintThanks: (m) => send(thanksCall(m)),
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
