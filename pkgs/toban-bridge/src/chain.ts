/**
 * The three on-chain calls the bridge makes, behind an interface so tests run
 * without a chain. Contract shapes are hackdays-io/toban `pkgs/contract`:
 * `Hats.isWearerOfHat`, `HatsTimeFrameModule.mintHat(hatId, wearer, time)`
 * (the bridge's wallet needs the workspace's `minterHat`), and
 * `ThanksToken.mintFrom(from, to, value, relatedRoles, data)` (needs `from`'s
 * `approveMint` to the bridge's wallet).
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
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { SyncConfig } from "./config";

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

export function viemChain(c: SyncConfig["chain"]): Chain {
  const chain = defineChain({
    id: c.chainId,
    name: `chain-${c.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [c.rpcUrl] } },
  });
  const account = privateKeyToAccount(c.privateKey);
  const transport = http(c.rpcUrl);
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
   * Simulate first (a revert throws with its reason), send, wait for success.
   * Only a failed simulation is `NotSentError`: a send that throws may still
   * have reached the node (e.g. a timeout), so it is not.
   */
  async function send(req: Parameters<typeof pub.simulateContract>[0]) {
    const request = await simulate(req);
    const hash = await wallet.writeContract(request);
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

/**
 * An error's text without its details: viem's full `message` repeats the
 * request, including the RPC URL (which often carries an API key).
 */
export function errorText(e: unknown): string {
  if (e && typeof e === "object" && "shortMessage" in e)
    return String((e as { shortMessage: unknown }).shortMessage);
  return e instanceof Error ? e.message : String(e);
}
