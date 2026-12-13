import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import config from "../cloudflare.config";
import releasePin from "../release.json" with { type: "json" };
import { buildPMTiles } from "./fixture";

const ARCHIVE = buildPMTiles();
const RELEASE_URL = `https://github.com/${releasePin.repo}/releases/download/${releasePin.tag}/${releasePin.asset}`;
const DATA = new URL("../../../data/watersheds/japan/", import.meta.url);

/**
 * The global fetch, as workerd has it: calling it with `this` bound to
 * anything but the global throws "Illegal invocation". It serves the fixture
 * archive by Range at the pinned release URL, so nothing touches the network.
 */
function workerdFetch(
  this: unknown,
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  if (this !== undefined && this !== globalThis)
    throw new TypeError("Illegal invocation");
  const url = input instanceof Request ? input.url : String(input);
  if (url !== RELEASE_URL) throw new Error(`unexpected fetch ${url}`);
  const range = new Headers(init?.headers).get("range") ?? "";
  const m = /^bytes=(\d+)-(\d+)$/.exec(range);
  if (!m) throw new Error(`no range: ${range}`);
  const body = ARCHIVE.slice(Number(m[1]), Number(m[2]) + 1);
  return Promise.resolve(
    new Response(body, {
      status: 206,
      headers: { "content-length": String(body.length) },
    }),
  );
}

let worker: typeof import("../src/worker").default;

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(workerdFetch));
  worker = (await import("../src/worker")).default;
});
afterEach(() => vi.unstubAllGlobals());

const get = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`https://resolver.test${path}`, init));

describe("worker fetch", () => {
  it("serves /v0 from the bundled attribute files", async () => {
    const meta = await get("/v0/meta");
    expect(meta.status).toBe(200);
    expect(meta.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await meta.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ id_version: "v0", id_status: "provisional" });
    const onDisk = fs.readFileSync(new URL("watershed_ids.csv", DATA), "utf8");
    expect((body.counts as { total: number }).total).toBe(
      onDisk.trim().split("\n").length - 1,
    );
    for (const path of ["/v0", "/v0/"])
      expect(((await (await get(path)).json()) as typeof body).counts).toEqual(
        body.counts,
      );
    const w = await get("/v0/watersheds/830307");
    expect(await w.json()).toMatchObject({
      name: "相模川",
      catalog_tags: ["830307"],
    });
    expect((await get("/v0/watersheds/999999")).status).toBe(404);
    expect(
      ((await (await get("/v0/openapi.json")).json()) as { openapi: string })
        .openapi,
    ).toBe("3.1.0");
  });

  it("reads polygons from the pinned release with an unbound global fetch", async () => {
    const res = await get("/v0/locate?lat=35.61&lon=139.19");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { watersheds: { id: string }[] };
    expect(body.watersheds[0].id).toBe("830307");
    expect(fetch).toHaveBeenCalled();
  });

  it("keeps settled tiles across requests but never awaits another request's reads", async () => {
    const locate = "/v0/locate?lat=35.61&lon=139.19";
    // A request whose reads never settle (in workerd: one that ended first).
    let hang = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(function (
        this: unknown,
        input: RequestInfo | URL,
        init?: RequestInit,
      ) {
        if (hang) return new Promise<Response>(() => {});
        return workerdFetch.call(this, input, init);
      }),
    );
    void get(locate);
    await new Promise((r) => setTimeout(r, 10));
    hang = false;
    expect((await get(locate)).status).toBe(200);
    const calls = vi.mocked(fetch).mock.calls.length;
    expect((await get(locate)).status).toBe(200);
    expect(vi.mocked(fetch).mock.calls.length).toBe(calls);
  });

  it("serves MCP on /mcp (POST only)", async () => {
    const res = await get("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "0" },
        },
      }),
    });
    expect(res.status).toBe(200);
    expect(
      ((await res.json()) as { result: { serverInfo: { name: string } } })
        .result.serverInfo.name,
    ).toBe("watershed-reference");
    expect((await get("/mcp")).status).toBe(405);
  });

  it("serves the landing page on / and 404 elsewhere", async () => {
    const page = await get("/");
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await page.text()).toBe(
      fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8"),
    );
    expect((await get("/nope")).status).toBe(404);
  });
});

describe("cloudflare.config.ts", () => {
  it("deploys src/worker.ts as ryuiki-watershed-api", () => {
    expect(config).toMatchObject({
      worker: {
        name: "ryuiki-watershed-api",
        entrypoint: "src/worker.ts",
        compatibilityFlags: ["nodejs_compat"],
        domains: ["resolver.ryuiki.org"],
        workersDev: false,
      },
    });
  });
});
