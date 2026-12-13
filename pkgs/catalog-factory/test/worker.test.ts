/**
 * The Worker's config and the parts of the port Node can check. The bundle
 * itself runs in local workerd in scripts/check-worker.mjs (`verify`).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../cloudflare.config";
import { KukanClient } from "../src/kukan";
import { kukanConfigFrom } from "../src/setup";

afterEach(() => vi.unstubAllGlobals());

describe("cloudflare.config.ts", () => {
  it("is the factory Worker on the test KUKAN", () => {
    expect(config).toMatchObject({
      worker: {
        name: "ryuiki-catalog-factory",
        entrypoint: "src/worker.ts",
        compatibilityFlags: ["nodejs_compat"],
        // One public entry, behind the zone's rate limit (AGENTS.md > Deploy).
        domains: ["od-factory.ryuiki.org"],
        workersDev: false,
        limits: { cpuMs: 30_000 },
        env: {
          KUKAN_URL: { type: "text", value: "https://catalog.ryuiki.org" },
        },
      },
    });
  });

  it("keeps observability off (it would record /mcp/<token> URLs)", () => {
    const worker: Record<string, unknown> = { ...config.worker };
    expect(worker.observability).toEqual({ enabled: false });
    expect(worker.logpush).toBeFalsy();
    expect(worker.tailConsumers).toBeUndefined();
  });
});

describe("kukanConfigFrom", () => {
  it("reads the Worker's env, not process.env", () => {
    vi.stubEnv("KUKAN_URL", "https://shell.example");
    try {
      expect(kukanConfigFrom({})).toBeNull();
      expect(
        kukanConfigFrom({ KUKAN_URL: "https://catalog.ryuiki.org/" }),
      ).toMatchObject({
        baseUrl: "https://catalog.ryuiki.org",
        org: "ryuiki-opendata",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("KukanClient's default fetch", () => {
  it("calls the global fetch unbound (workerd refuses `this.fetchImpl(...)`)", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", function (this: unknown, input: string) {
      if (this !== undefined && this !== globalThis)
        throw new TypeError("Illegal invocation");
      seen.push(input);
      return Promise.resolve(Response.json({ id: "r1", url: "u" }));
    });
    const client = new KukanClient("https://kukan.test", "kukan_tok");
    await client.getResource("r1");
    expect(seen).toEqual(["https://kukan.test/api/v1/resources/r1"]);
  });
});
