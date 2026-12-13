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
  BRIDGE_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  HATS_ADDRESS: `0x${"2".repeat(40)}`,
  HATS_TIME_FRAME_MODULE_ADDRESS: `0x${"3".repeat(40)}`,
  CONTRIBUTOR_HAT_ID: "42",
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
  it("leaves THX off until THX_FROM is set", () => {
    expect(syncConfig(ENV).thanks).toBeUndefined();
    const c = syncConfig({
      ...ENV,
      THX_FROM: `0x${"c".repeat(40)}`,
      THX_FROM_HAT_IDS: "7, 0x10",
      THX_AMOUNT: "0.5",
      THANKS_TOKEN_ADDRESS: `0x${"d".repeat(40)}`,
    });
    expect(c.thanks).toMatchObject({
      fromHatIds: [7n, 16n],
      amount: 5n * 10n ** 17n,
    });
  });

  it("refuses a half-configured THX", () => {
    expect(() =>
      syncConfig({ ...ENV, THX_FROM: `0x${"c".repeat(40)}` }),
    ).toThrow("THX_FROM_HAT_IDS is not set");
  });

  it("refuses malformed values", () => {
    expect(() => syncConfig({ ...ENV, HATS_ADDRESS: "0x12" })).toThrow(
      "HATS_ADDRESS is not an address",
    );
    expect(() => syncConfig({ ...ENV, CONTRIBUTOR_HAT_ID: "-1" })).toThrow(
      "CONTRIBUTOR_HAT_ID",
    );
  });
});
