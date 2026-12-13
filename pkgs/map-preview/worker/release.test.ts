import { describe, expect, it, vi } from "vitest";
import type { ReleasePin } from "../server/releasePin";
import worker from "./index";
import { type RangeCache, releasePath, serveRelease } from "./release";

const pin: ReleasePin = {
  repo: "owner/repo",
  tag: "watersheds-2026-12-01",
  asset: "watersheds.pmtiles",
  bytes: 100,
  sha256: "ab".repeat(32),
};
const bytes = Uint8Array.from({ length: pin.bytes }, (_, i) => i);
const url = `https://map.example${releasePath(pin)}`;

/** A GitHub release download: answers Range like the real one. */
function upstream(total = pin.bytes) {
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range");
    const m = range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!m)
      return new Response(bytes, {
        status: 200,
        headers: { "content-length": String(total) },
      });
    const [start, end] = [Number(m[1]), Number(m[2])];
    return new Response(bytes.slice(start, end + 1), {
      status: 206,
      headers: { "content-range": `bytes ${start}-${end}/${total}` },
    });
  });
}

function memoryCache(): RangeCache & { store: Map<string, Response> } {
  const store = new Map<string, Response>();
  return {
    store,
    async match(key) {
      return store.get(key)?.clone();
    },
    async put(key, res) {
      store.set(key, new Response(await res.arrayBuffer(), res));
    },
  };
}

describe("serveRelease", () => {
  it("serves the path the app fetches", () => {
    expect(releasePath(pin)).toBe(
      "/__layers/release/watersheds-2026-12-01/watersheds.pmtiles",
    );
  });

  it("proxies a range from the pinned release download", async () => {
    const fetch = upstream();
    const res = await serveRelease(
      new Request(url, { headers: { range: "bytes=10-19" } }),
      pin,
      { fetch },
    );
    expect(fetch).toHaveBeenCalledWith(
      "https://github.com/owner/repo/releases/download/watersheds-2026-12-01/watersheds.pmtiles",
      { headers: { range: "bytes=10-19" } },
    );
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 10-19/100");
    expect(res.headers.get("content-length")).toBe("10");
    expect(res.headers.get("etag")).toBe(`"${pin.sha256}"`);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
  });

  it("serves the whole file without a Range", async () => {
    const res = await serveRelease(new Request(url), pin, {
      fetch: upstream(),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("100");
    expect((await res.arrayBuffer()).byteLength).toBe(100);
  });

  it("answers HEAD and bad ranges without going upstream", async () => {
    const fetch = upstream();
    const head = await serveRelease(new Request(url, { method: "HEAD" }), pin, {
      fetch,
    });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("100");
    const bad = await serveRelease(
      new Request(url, { headers: { range: "bytes=100-" } }),
      pin,
      { fetch },
    );
    expect(bad.status).toBe(416);
    expect(bad.headers.get("content-range")).toBe("bytes */100");
    expect(bad.headers.get("cache-control")).toBe("no-store");
    const post = await serveRelease(new Request(url, { method: "POST" }), pin, {
      fetch,
    });
    expect(post.status).toBe(405);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is a 502 when the upstream size is not the pinned one", async () => {
    const ranged = await serveRelease(
      new Request(url, { headers: { range: "bytes=0-9" } }),
      pin,
      { fetch: upstream(101) },
    );
    expect(ranged.status).toBe(502);
    const whole = await serveRelease(new Request(url), pin, {
      fetch: upstream(101),
    });
    expect(whole.status).toBe(502);
  });

  it("is a 502 when GitHub cannot be reached", async () => {
    const res = await serveRelease(
      new Request(url, { headers: { range: "bytes=0-9" } }),
      pin,
      {
        fetch: async () => {
          throw new Error("network down");
        },
      },
    );
    expect(res.status).toBe(502);
  });

  it("caches each range and serves repeats from the cache", async () => {
    const fetch = upstream();
    const cache = memoryCache();
    const pending: Promise<unknown>[] = [];
    const deps = {
      fetch,
      cache,
      waitUntil: (p: Promise<unknown>) => pending.push(p),
    };
    const req = () => new Request(url, { headers: { range: "bytes=0-3" } });
    const first = await serveRelease(req(), pin, deps);
    expect([...new Uint8Array(await first.arrayBuffer())]).toEqual([
      0, 1, 2, 3,
    ]);
    await Promise.all(pending);
    expect(cache.store.size).toBe(1);
    const second = await serveRelease(req(), pin, deps);
    expect(second.status).toBe(206);
    expect(second.headers.get("content-range")).toBe("bytes 0-3/100");
    expect([...new Uint8Array(await second.arrayBuffer())]).toEqual([
      0, 1, 2, 3,
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("worker", () => {
  it("answers only the pinned release path", async () => {
    const ctx = { waitUntil: () => {} };
    const res = await worker.fetch(
      new Request("https://map.example/__layers/release/other/x.pmtiles"),
      {},
      ctx,
    );
    expect(res.status).toBe(404);
    const root = await worker.fetch(
      new Request("https://map.example/nope"),
      {},
      ctx,
    );
    expect(root.status).toBe(404);
  });
});
