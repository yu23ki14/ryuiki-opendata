import { getAddress } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IdentityClient } from "../src/identity";
import { DEFAULT_SYNC_SCHEDULE, syncSchedule } from "../src/schedule";
import { EXTRAS_CONTRIBUTOR } from "../src/sync";
import worker, { scheduledSync } from "../src/worker";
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

/** Every sync setting, and no CRON_SECRET: the Cron Trigger does not need it. */
const SYNC_ENV = {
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
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("worker fetch", () => {
  it("serves the routes of src/http.ts", async () => {
    const page = await worker.fetch(
      new Request("https://bridge.test/connect"),
      {},
    );
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(
      '<form method="post" action="/connect">',
    );
    const sync = await worker.fetch(
      new Request("https://bridge.test/api/sync"),
      {},
    );
    expect(sync.status).toBe(503);
    expect(await sync.json()).toMatchObject({ error: "not_configured" });
  });
});

describe("worker scheduled", () => {
  it("logs not_configured, naming the variable but no value, and does not throw", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const waits: Promise<unknown>[] = [];
    const { RPC_URL: _, ...env } = SYNC_ENV;
    worker.scheduled(
      { cron: DEFAULT_SYNC_SCHEDULE, scheduledTime: Date.now() },
      env,
      { waitUntil: (p) => waits.push(p) },
    );
    expect(waits).toHaveLength(1);
    await expect(waits[0]).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    const line = String(warn.mock.calls[0][0]);
    expect(JSON.parse(line)).toEqual({
      sync: "not_configured",
      detail: "RPC_URL is not set",
    });
    expect(line).not.toContain(TOKEN);
    expect(line).not.toContain(LOOKUP_SECRET);
  });

  it("runs the sync without CRON_SECRET", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const kukan = new FakeKukan();
    const identity = new FakeIdentity();
    const chain = new FakeChain();
    const alice = getAddress(`0x${"a".repeat(40)}`);
    identity.wallets.set("alice", alice);
    kukan.publish(
      { id: "p1", name: "sagami-wq" },
      new Date(Date.now() - 60_000).toISOString(),
    );

    const result = await scheduledSync(SYNC_ENV, {
      fetch: router(kukan, identity),
      chain,
    });

    expect(result?.outcomes.map((o) => o.status)).toEqual(["done"]);
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_CONTRIBUTOR]).toBe(alice);
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({
      sync: "ok",
      events: 1,
      insufficientBudget: 0,
      pendingReview: [],
    });
  });

  it("logs an empty share budget as an error, without throwing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const kukan = new FakeKukan();
    const identity = new FakeIdentity();
    const chain = new FakeChain();
    chain.balance = 1n;
    identity.wallets.set("alice", getAddress(`0x${"a".repeat(40)}`));
    kukan.publish(
      { id: "p1", name: "sagami-wq" },
      new Date(Date.now() - 60_000).toISOString(),
    );

    const result = await scheduledSync(SYNC_ENV, {
      fetch: router(kukan, identity),
      chain,
    });

    expect(result?.outcomes[0].status).toBe("insufficient_budget");
    expect(JSON.parse(String(error.mock.calls[0][0]))).toMatchObject({
      sync: "insufficient_budget",
      insufficientBudget: 1,
    });
  });

  it("logs a failed run without throwing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await scheduledSync(SYNC_ENV, {
      fetch: async () => {
        throw new Error("network down");
      },
      chain: new FakeChain(),
    });
    expect(result).toBeUndefined();
    expect(JSON.parse(String(error.mock.calls[0][0]))).toMatchObject({
      sync: "failed",
    });
  });
});

describe("SYNC_SCHEDULE", () => {
  it("defaults to every 15 minutes and accepts a 5-field cron", () => {
    expect(syncSchedule(undefined)).toBe("*/15 * * * *");
    expect(syncSchedule("  ")).toBe("*/15 * * * *");
    expect(syncSchedule(" 0 3 * * * ")).toBe("0 3 * * *");
    expect(syncSchedule("0,30 1-5 * * 1")).toBe("0,30 1-5 * * 1");
    expect(syncSchedule("0-30/10 */2 1 1,6 0")).toBe("0-30/10 */2 1 1,6 0");
  });

  it("refuses anything else", () => {
    for (const bad of [
      "every hour",
      "* * * *",
      "* * * * * *",
      "0 3 * * MON",
      "*/0 * * * *",
      "99 99 * * *",
      "--- * * * *",
      "5-1 * * * *",
      "0 0 0 * *",
      "0 0 * * 7",
    ])
      expect(() => syncSchedule(bad)).toThrow("SYNC_SCHEDULE");
  });

  it("is the Cron Trigger of cloudflare.config.ts", async () => {
    vi.stubEnv("SYNC_SCHEDULE", "0 3 * * *");
    const config = (await import("../cloudflare.config")).default;
    expect(config).toMatchObject({
      worker: {
        name: "ryuiki-toban-bridge",
        entrypoint: "src/worker.ts",
        compatibilityFlags: ["nodejs_compat"],
        domains: ["toban-bridge.ryuiki.org"],
        triggers: [{ type: "scheduled", schedule: "0 3 * * *" }],
      },
    });
    // The Turnkey identifiers are plain vars (#65); the key pair is secret.
    const env = config.worker?.env ?? {};
    expect(Object.keys(env)).toEqual(
      expect.arrayContaining([
        "TURNKEY_API_BASE_URL",
        "TURNKEY_ORGANIZATION_ID",
        "TURNKEY_SIGNER_ADDRESS",
      ]),
    );
    const vars = JSON.stringify(env);
    for (const v of [
      "https://api.turnkey.com",
      "24cfae8c-aae0-4341-8492-295057f66bac",
      "0x0d7664bcCCb4637a96cBC819853e556ffFAFdC9c",
    ])
      expect(vars).toContain(v);
    expect(vars).not.toContain("TURNKEY_API_P");

    vi.resetModules();
    vi.stubEnv("SYNC_SCHEDULE", "");
    const fallback = (await import("../cloudflare.config")).default;
    expect(fallback).toMatchObject({
      worker: { triggers: [{ schedule: DEFAULT_SYNC_SCHEDULE }] },
    });

    vi.resetModules();
    vi.stubEnv("SYNC_SCHEDULE", "hourly");
    await expect(import("../cloudflare.config")).rejects.toThrow(
      "SYNC_SCHEDULE",
    );
  });
});

describe("the default fetch", () => {
  it("calls the global fetch unbound (workerd refuses `this.fetch(...)`)", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", function (this: unknown, input: string) {
      if (this !== undefined && this !== globalThis)
        throw new TypeError("Illegal invocation");
      seen.push(input);
      return Promise.resolve(
        new Response("{}", { status: input.startsWith(IDENTITY) ? 404 : 401 }),
      );
    });
    try {
      const res = await worker.fetch(
        new Request("https://bridge.test/connect", {
          method: "POST",
          body: new URLSearchParams({ token: "bogus" }),
        }),
        {
          KUKAN_API_URL: KUKAN,
          TOBAN_APP_URL: "https://toban.test",
          VERIFIER_PRIVATE_KEY: "unused",
        },
      );
      expect(res.status).toBe(401);
      expect(seen).toEqual([`${KUKAN}/api/v1/users/me`]);
      expect(
        await new IdentityClient(IDENTITY, LOOKUP_SECRET).walletOf("alice"),
      ).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
