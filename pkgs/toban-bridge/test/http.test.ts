import { describe, expect, it } from "vitest";
import { syncConfig } from "../src/config";
import { handle } from "../src/http";
import {
  FakeChain,
  FakeIdentity,
  FakeKukan,
  IDENTITY,
  KUKAN,
  LOOKUP_SECRET,
  router,
  TOKEN,
} from "./fakes";

const ENV = {
  KUKAN_API_URL: KUKAN,
  KUKAN_API_TOKEN: TOKEN,
  TOBAN_IDENTITY_URL: IDENTITY,
  TOBAN_LOOKUP_SECRET: LOOKUP_SECRET,
  CHAIN_ID: "84532",
  RPC_URL: "http://rpc.test",
  TURNKEY_ORGANIZATION_ID: "org-test",
  TURNKEY_SIGNER_ADDRESS: `0x${"4".repeat(40)}`,
  TURNKEY_API_PUBLIC_KEY: `02${"5".repeat(64)}`,
  TURNKEY_API_PRIVATE_KEY: "6".repeat(64),
  SHARE_HAT_ID:
    "0x0000000100020003000000000000000000000000000000000000000000000000",
  HATS_FRACTION_TOKEN_MODULE_ADDRESS: `0x${"f".repeat(40)}`,
  CRON_SECRET: "cron-secret",
};

const sync = (
  headers: Record<string, string> = {},
  env: Record<string, string> = ENV,
) =>
  handle(new Request("http://bridge.test/api/sync", { headers }), env, {
    fetch: router(new FakeKukan(), new FakeIdentity()),
    chain: new FakeChain(),
  });

describe("/api/sync", () => {
  it("refuses a request without the cron secret", async () => {
    expect((await sync()).status).toBe(401);
    expect((await sync({ authorization: "Bearer wrong" })).status).toBe(401);
  });

  it("runs with the cron secret", async () => {
    const res = await sync({ authorization: "Bearer cron-secret" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcomes: [], truncated: false });
  });

  it("is 503, not open, when CRON_SECRET is missing", async () => {
    const { CRON_SECRET: _, ...env } = ENV;
    for (const authorization of ["Bearer ", "Bearer undefined", ""]) {
      const res = await sync({ authorization }, env);
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        detail: "CRON_SECRET is not set",
      });
    }
  });

  it("is 503 when a setting is missing", async () => {
    const { RPC_URL: _, ...env } = ENV;
    const res = await sync({ authorization: "Bearer cron-secret" }, env);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ detail: "RPC_URL is not set" });
  });
});

describe("syncConfig", () => {
  it("reads the share role and its contract", () => {
    expect(syncConfig(ENV).chain).toMatchObject({
      shareHatId: BigInt(ENV.SHARE_HAT_ID),
      shareModule: ENV.HATS_FRACTION_TOKEN_MODULE_ADDRESS,
    });
    expect(syncConfig({ ...ENV, SHARE_HAT_ID: "42" }).chain.shareHatId).toBe(
      42n,
    );
  });

  it("no longer reads any THX setting", () => {
    const c = syncConfig({ ...ENV, THX_FROM: `0x${"c".repeat(40)}` });
    expect(c).not.toHaveProperty("thanks");
  });

  it("signs with Turnkey: default API URL, the CLI's :p256 stripped", () => {
    expect(syncConfig(ENV).chain.signer).toEqual({
      apiBaseUrl: "https://api.turnkey.com",
      organizationId: "org-test",
      signWith: ENV.TURNKEY_SIGNER_ADDRESS,
      apiPublicKey: ENV.TURNKEY_API_PUBLIC_KEY,
      apiPrivateKey: ENV.TURNKEY_API_PRIVATE_KEY,
    });
    const c = syncConfig({
      ...ENV,
      TURNKEY_API_BASE_URL: "http://turnkey.test/",
      TURNKEY_API_PRIVATE_KEY: `${ENV.TURNKEY_API_PRIVATE_KEY}:p256`,
    });
    expect(c.chain.signer.apiBaseUrl).toBe("http://turnkey.test");
    expect(c.chain.signer.apiPrivateKey).toBe(ENV.TURNKEY_API_PRIVATE_KEY);
  });

  it.each([
    "CHAIN_ID",
    "RPC_URL",
    "SHARE_HAT_ID",
    "HATS_FRACTION_TOKEN_MODULE_ADDRESS",
    "TURNKEY_ORGANIZATION_ID",
    "TURNKEY_SIGNER_ADDRESS",
    "TURNKEY_API_PUBLIC_KEY",
    "TURNKEY_API_PRIVATE_KEY",
  ] as const)("is not_configured without %s", async (key) => {
    const { [key]: _, ...env } = ENV;
    expect(() => syncConfig(env)).toThrow(`${key} is not set`);
    const res = await sync({ authorization: "Bearer cron-secret" }, env);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: "not_configured",
      detail: `${key} is not set`,
    });
  });

  it("refuses malformed Turnkey keys", () => {
    expect(() =>
      syncConfig({ ...ENV, TURNKEY_API_PUBLIC_KEY: `04${"5".repeat(128)}` }),
    ).toThrow("TURNKEY_API_PUBLIC_KEY");
    expect(() =>
      syncConfig({ ...ENV, TURNKEY_API_PRIVATE_KEY: "-----BEGIN PRIVATE KEY" }),
    ).toThrow("TURNKEY_API_PRIVATE_KEY is not 64 hex");
    expect(() =>
      syncConfig({ ...ENV, TURNKEY_SIGNER_ADDRESS: "0x12" }),
    ).toThrow("TURNKEY_SIGNER_ADDRESS is not an address");
  });

  it("refuses malformed values", () => {
    expect(() => syncConfig({ ...ENV, SHARE_HAT_ID: "-1" })).toThrow(
      "SHARE_HAT_ID is not an unsigned integer",
    );
    expect(() =>
      syncConfig({ ...ENV, HATS_FRACTION_TOKEN_MODULE_ADDRESS: "0x12" }),
    ).toThrow("HATS_FRACTION_TOKEN_MODULE_ADDRESS is not an address");
  });
});
