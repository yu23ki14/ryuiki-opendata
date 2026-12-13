/**
 * Settings from the environment. What #45 has not decided yet — which chain
 * and workspace (CHAIN_ID, contract addresses, CONTRIBUTOR_HAT_ID) and whose
 * allowance the per-dataset THX comes from (THX_*) — is only ever read here.
 */

import { type Address, parseUnits } from "viem";
import type { TurnkeyConfig } from "./signer/turnkey";

export type Env = Record<string, string | undefined>;

export type KukanConfig = {
  /** KUKAN's API origin, e.g. https://catalog.ryuiki.org (routes are /api/v1/...). */
  apiUrl: string;
  /** Origin of the dataset pages: `${siteUrl}/dataset/<name>`. */
  siteUrl: string;
};

export type ConnectConfig = {
  kukan: KukanConfig;
  /** Toban frontend origin; the user is sent to `${tobanAppUrl}/connect/kukan#token=`. */
  tobanAppUrl: string;
  /** ES256 private key (PEM PKCS#8) that signs verifier tokens. */
  verifierPrivateKey: string;
  verifierIssuer: string;
};

export type ThanksConfig = {
  tokenAddress: Address;
  /** Whose mint allowance the THX uses (they `approveMint` the bridge's wallet). */
  from: Address;
  /** Hats of `from` passed as `relatedRoles` (they set its mintable amount). */
  fromHatIds: bigint[];
  /** In the token's base units (THX has 18 decimals; THX_AMOUNT is in whole THX). */
  amount: bigint;
};

export type SyncConfig = {
  kukan: KukanConfig & { token: string; ownerOrg?: string };
  identity: { url: string; lookupSecret: string };
  chain: {
    chainId: number;
    rpcUrl: string;
    /** Writes are signed by this Turnkey wallet; reads and simulations use `rpcUrl`. */
    signer: TurnkeyConfig;
    hatsAddress: Address;
    timeFrameModuleAddress: Address;
    contributorHatId: bigint;
  };
  /** Undefined → no THX, only the role (#45 item 4 is undecided). */
  thanks?: ThanksConfig;
  lookbackHours: number;
};

export class ConfigError extends Error {}

export const DEFAULT_VERIFIER_ISSUER = "kukan-toban-bridge";
export const DEFAULT_LOOKBACK_HOURS = 168;
export const DEFAULT_TURNKEY_API_BASE_URL = "https://api.turnkey.com";
/** ThanksToken is an OpenZeppelin ERC20 with the default decimals. */
export const THX_DECIMALS = 18;

function need(env: Env, key: string): string {
  const v = env[key]?.trim();
  if (!v) throw new ConfigError(`${key} is not set`);
  return v;
}

function address(env: Env, key: string): Address {
  const v = need(env, key);
  if (!/^0x[0-9a-fA-F]{40}$/.test(v))
    throw new ConfigError(`${key} is not an address`);
  return v as Address;
}

function uint(env: Env, key: string): bigint {
  const v = need(env, key);
  if (!/^\d+$/.test(v) && !/^0x[0-9a-fA-F]+$/.test(v))
    throw new ConfigError(`${key} is not an unsigned integer`);
  return BigInt(v);
}

/** PEM keys in env vars often arrive with literal `\n`. */
const pem = (v: string) => v.replace(/\\n/g, "\n");

function kukan(env: Env): KukanConfig {
  const apiUrl = need(env, "KUKAN_API_URL").replace(/\/+$/, "");
  const siteUrl = (env.KUKAN_SITE_URL?.trim() || apiUrl).replace(/\/+$/, "");
  return { apiUrl, siteUrl };
}

export function connectConfig(env: Env): ConnectConfig {
  return {
    kukan: kukan(env),
    tobanAppUrl: need(env, "TOBAN_APP_URL").replace(/\/+$/, ""),
    verifierPrivateKey: pem(need(env, "VERIFIER_PRIVATE_KEY")),
    verifierIssuer: env.VERIFIER_ISSUER?.trim() || DEFAULT_VERIFIER_ISSUER,
  };
}

function thanks(env: Env): ThanksConfig | undefined {
  if (!env.THX_FROM?.trim()) return undefined;
  const fromHatIds = need(env, "THX_FROM_HAT_IDS")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => uint({ v: s }, "v"));
  const raw = need(env, "THX_AMOUNT");
  if (!/^\d+(\.\d{1,18})?$/.test(raw))
    throw new ConfigError("THX_AMOUNT is not a decimal number of THX");
  const amount = parseUnits(raw, THX_DECIMALS);
  if (amount === 0n) throw new ConfigError("THX_AMOUNT must be > 0");
  return {
    tokenAddress: address(env, "THANKS_TOKEN_ADDRESS"),
    from: address(env, "THX_FROM"),
    fromHatIds,
    amount,
  };
}

/**
 * The Turnkey signer. Org, URL and address are plain vars; the API key pair is
 * a secret. `turnkey generate api-key` writes the private key as `<hex>:p256`:
 * the suffix is meant to be dropped, but is stripped here too.
 */
function turnkey(env: Env): TurnkeyConfig {
  const apiBaseUrl = (
    env.TURNKEY_API_BASE_URL?.trim() || DEFAULT_TURNKEY_API_BASE_URL
  ).replace(/\/+$/, "");
  if (!/^https?:\/\/\S+$/.test(apiBaseUrl))
    throw new ConfigError("TURNKEY_API_BASE_URL is not a URL");
  const apiPublicKey = need(env, "TURNKEY_API_PUBLIC_KEY");
  if (!/^0[23][0-9a-fA-F]{64}$/.test(apiPublicKey))
    throw new ConfigError(
      "TURNKEY_API_PUBLIC_KEY is not a compressed P-256 key (66 hex)",
    );
  const apiPrivateKey = need(env, "TURNKEY_API_PRIVATE_KEY").replace(
    /:p256$/,
    "",
  );
  if (!/^[0-9a-fA-F]{64}$/.test(apiPrivateKey))
    throw new ConfigError("TURNKEY_API_PRIVATE_KEY is not 64 hex");
  return {
    apiBaseUrl,
    organizationId: need(env, "TURNKEY_ORGANIZATION_ID"),
    signWith: address(env, "TURNKEY_SIGNER_ADDRESS"),
    apiPublicKey,
    apiPrivateKey,
  };
}

export function syncConfig(env: Env): SyncConfig {
  const chainId = Number(need(env, "CHAIN_ID"));
  if (!Number.isSafeInteger(chainId) || chainId <= 0)
    throw new ConfigError("CHAIN_ID is not a chain id");
  const lookbackHours = Number(
    env.LOOKBACK_HOURS?.trim() || DEFAULT_LOOKBACK_HOURS,
  );
  if (!(lookbackHours > 0)) throw new ConfigError("LOOKBACK_HOURS must be > 0");
  return {
    kukan: {
      ...kukan(env),
      token: need(env, "KUKAN_API_TOKEN"),
      ownerOrg: env.KUKAN_OWNER_ORG?.trim() || undefined,
    },
    identity: {
      url: need(env, "TOBAN_IDENTITY_URL").replace(/\/+$/, ""),
      lookupSecret: need(env, "TOBAN_LOOKUP_SECRET"),
    },
    chain: {
      chainId,
      rpcUrl: need(env, "RPC_URL"),
      signer: turnkey(env),
      hatsAddress: address(env, "HATS_ADDRESS"),
      timeFrameModuleAddress: address(env, "HATS_TIME_FRAME_MODULE_ADDRESS"),
      contributorHatId: uint(env, "CONTRIBUTOR_HAT_ID"),
    },
    thanks: thanks(env),
    lookbackHours,
  };
}

/** Only the manual `GET /api/sync` needs it; the Cron Trigger calls `scheduled()`. */
export function cronSecret(env: Env): string {
  return need(env, "CRON_SECRET");
}
