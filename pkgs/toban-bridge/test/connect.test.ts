import {
  exportPKCS8,
  exportSPKI,
  generateKeyPair,
  importSPKI,
  jwtVerify,
} from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handle } from "../src/http";
import { FakeIdentity, FakeKukan, KUKAN, router } from "./fakes";

const USER_TOKEN = "kukan_alice_secret_token";
let privatePem: string;
let publicPem: string;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("ES256", {
    extractable: true,
  });
  privatePem = await exportPKCS8(privateKey);
  publicPem = await exportSPKI(publicKey);
});

afterEach(() => vi.restoreAllMocks());

function env() {
  return {
    KUKAN_API_URL: KUKAN,
    TOBAN_APP_URL: "https://toban.test/",
    // As a hosted env var or secret often holds it: one line with literal \n.
    VERIFIER_PRIVATE_KEY: privatePem.replace(/\n/g, "\\n"),
  };
}

function post(token: string) {
  return new Request("http://bridge.test/connect", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  });
}

function fakes() {
  const kukan = new FakeKukan();
  kukan.users.set(USER_TOKEN, { id: "user-alice", name: "alice" });
  return router(kukan, new FakeIdentity());
}

describe("/connect", () => {
  it("serves the form", async () => {
    const res = await handle(new Request("http://bridge.test/connect"), env());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toContain('name="token"');
  });

  it("sends a known KUKAN user to Toban with a verifier token Toban can verify", async () => {
    const before = Math.floor(Date.now() / 1000);
    const res = await handle(post(USER_TOKEN), env(), { fetch: fakes() });

    expect(res.status).toBe(303);
    const location = res.headers.get("location") ?? "";
    expect(location.startsWith("https://toban.test/connect/kukan#token=")).toBe(
      true,
    );
    const jwt = location.split("#token=")[1];
    const { payload, protectedHeader } = await jwtVerify(
      jwt,
      await importSPKI(publicPem, "ES256"),
      { issuer: "kukan-toban-bridge", algorithms: ["ES256"] },
    );
    expect(protectedHeader.alg).toBe("ES256");
    expect(payload).toMatchObject({
      provider: "kukan",
      accountId: "user-alice",
    });
    expect(payload.exp).toBeGreaterThanOrEqual(before + 600);
    expect(payload.exp).toBeLessThanOrEqual(before + 601 + 5);
  });

  it("uses VERIFIER_ISSUER when set", async () => {
    const res = await handle(
      post(USER_TOKEN),
      { ...env(), VERIFIER_ISSUER: "other" },
      { fetch: fakes() },
    );
    const jwt = (res.headers.get("location") ?? "").split("#token=")[1];
    const { payload } = await jwtVerify(
      jwt,
      await importSPKI(publicPem, "ES256"),
    );
    expect(payload.iss).toBe("other");
  });

  it("issues nothing for a token KUKAN refuses", async () => {
    const res = await handle(post("kukan_wrong"), env(), { fetch: fakes() });
    expect(res.status).toBe(401);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toContain("受け付けませんでした");
  });

  it("issues nothing when KUKAN answers without a user id", async () => {
    const noId = async () => new Response("{}", { status: 200 });
    const res = await handle(post(USER_TOKEN), env(), { fetch: noId });
    expect(res.status).toBe(502);
    expect(res.headers.get("location")).toBeNull();
  });

  it("asks again for an empty token", async () => {
    const res = await handle(post(""), env(), { fetch: fakes() });
    expect(res.status).toBe(400);
  });

  it("never puts the KUKAN token in a response or a log", async () => {
    const logs: unknown[] = [];
    for (const m of ["log", "info", "warn", "error"] as const)
      vi.spyOn(console, m).mockImplementation((...a) => void logs.push(...a));

    const failing = () => Promise.reject(new Error(`boom ${USER_TOKEN}`));
    const responses = [
      await handle(post(USER_TOKEN), env(), { fetch: fakes() }),
      await handle(post(USER_TOKEN), env(), { fetch: failing }),
      await handle(
        post(USER_TOKEN),
        { ...env(), VERIFIER_PRIVATE_KEY: "broken" },
        { fetch: fakes() },
      ),
    ];
    for (const res of responses) {
      expect(await res.text()).not.toContain(USER_TOKEN);
      expect(JSON.stringify([...res.headers])).not.toContain(USER_TOKEN);
    }
    expect(responses.map((r) => r.status)).toEqual([303, 502, 500]);
    expect(JSON.stringify(logs.map(String))).not.toContain(USER_TOKEN);
  });

  it("is 503 naming the missing setting, not its value", async () => {
    const res = await handle(post(USER_TOKEN), { KUKAN_API_URL: KUKAN });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "not_configured",
      detail: "TOBAN_APP_URL is not set",
    });
  });
});
