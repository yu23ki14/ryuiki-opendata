/**
 * Issues the bridge's role shares once: `mintInitialSupply(SHARE_HAT_ID,
 * bridge, amount)` on the workspace's HatsFractionTokenModule (#66 > admin
 * prerequisites), sent FROM the bridge wallet. The contract lets a wearer of
 * the hat call it, and the bridge wears it.
 *
 * The bridge's own API key cannot sign this (its policy allows only
 * safeTransferFrom), so it is signed with the ROOT user's API key (root
 * bypasses Turnkey policies). The policy is not changed.
 *
 *   node pkgs/toban-bridge/scripts/mint-initial-shares.ts            # dry run: checks + simulation, sends nothing
 *   node pkgs/toban-bridge/scripts/mint-initial-shares.ts --send     # signs with Turnkey and broadcasts
 *
 * Options: --amount <n> (default 10000). Env: TK_ADMIN_KEY (key name in
 * ~/.config/turnkey/keys, default toban-turnkey-admin; read only with --send).
 * The workspace values are those of cloudflare.config.ts (#70); change both.
 * A human runs --send: it is an on-chain operation (AGENTS.md > Invariants).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  encodePacked,
  formatEther,
  http,
  keccak256,
  parseAbi,
} from "viem";
import { base } from "viem/chains";
import { turnkeyAccount } from "../src/signer/turnkey.ts";

const RPC_URL = "https://mainnet.base.org";
const HATS: Address = "0x3bc1A0Ad72417f2d411118085256fC53CBdDd137";
const SHARE_MODULE: Address = "0xaa22ae5007dac0889fdd959fb3f5b494701aea3a";
const SHARE_HAT_ID =
  0x0000076d00010002000000000000000000000000000000000000000000000000n;
const BRIDGE: Address = "0x0d7664bcCCb4637a96cBC819853e556ffFAFdC9c";
const TURNKEY_ORG = "24cfae8c-aae0-4341-8492-295057f66bac";

const ABI = parseAbi([
  "function mintInitialSupply(uint256 _hatId, address _wearer, uint256 _amount)",
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function isWearerOfHat(address account, uint256 hatId) view returns (bool)",
]);

const { values } = parseArgs({
  options: {
    send: { type: "boolean", default: false },
    amount: { type: "string", default: "10000" },
  },
});
const amount = BigInt(values.amount);
if (amount <= 0n) throw new Error("--amount must be > 0");

const tokenId = BigInt(
  keccak256(encodePacked(["uint256", "address"], [SHARE_HAT_ID, BRIDGE])),
);
const pub = createPublicClient({ chain: base, transport: http(RPC_URL) });

const [wears, balance, eth] = await Promise.all([
  pub.readContract({
    address: HATS,
    abi: ABI,
    functionName: "isWearerOfHat",
    args: [BRIDGE, SHARE_HAT_ID],
  }),
  pub.readContract({
    address: SHARE_MODULE,
    abi: ABI,
    functionName: "balanceOf",
    args: [BRIDGE, tokenId],
  }),
  pub.getBalance({ address: BRIDGE }),
]);
console.log(`bridge ${BRIDGE}`);
console.log(
  `  wears hat 0x${SHARE_HAT_ID.toString(16).padStart(64, "0")}: ${wears}`,
);
console.log(`  share token id ${tokenId}: balance ${balance}`);
console.log(`  ETH ${formatEther(eth)}`);
if (!wears) throw new Error("the bridge does not wear the hat");
if (balance > 0n) throw new Error("already issued (TokenAlreadyMinted)");

const call = {
  address: SHARE_MODULE,
  abi: ABI,
  functionName: "mintInitialSupply",
  args: [SHARE_HAT_ID, BRIDGE, amount],
  account: BRIDGE,
} as const;
const { request } = await pub.simulateContract(call);
const gas = await pub.estimateContractGas(call);
const fees = await pub.estimateFeesPerGas();
const maxCost = gas * (fees.maxFeePerGas ?? 0n);
console.log(`mintInitialSupply(hat, bridge, ${amount}) on ${SHARE_MODULE}`);
console.log(`  simulation: ok`);
console.log(`  gas ${gas}, at most ${formatEther(maxCost)} ETH`);
if (eth < maxCost) throw new Error("not enough ETH for gas");

if (!values.send) {
  console.log("dry run: nothing sent. Add --send to sign and broadcast.");
  process.exit(0);
}

const keyName = process.env.TK_ADMIN_KEY || "toban-turnkey-admin";
const dir = join(homedir(), ".config/turnkey/keys");
const account = turnkeyAccount({
  apiBaseUrl: "https://api.turnkey.com",
  organizationId: TURNKEY_ORG,
  signWith: BRIDGE,
  apiPublicKey: readFileSync(join(dir, `${keyName}.public`), "utf8").trim(),
  apiPrivateKey: readFileSync(join(dir, `${keyName}.private`), "utf8")
    .trim()
    .split(":")[0],
});
const wallet = createWalletClient({
  chain: base,
  transport: http(RPC_URL),
  account,
});
const hash = await wallet.writeContract({ ...request, account });
console.log(`sent: https://basescan.org/tx/${hash}`);
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success") throw new Error(`tx ${hash} reverted`);
const after = await pub.readContract({
  address: SHARE_MODULE,
  abi: ABI,
  functionName: "balanceOf",
  args: [BRIDGE, tokenId],
});
console.log(`done: bridge share balance ${after}`);
