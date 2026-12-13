// The Worker's only job: serve the release asset pinned in release.json at
// /__layers/release/<tag>/<asset>, by HTTP Range, from GitHub. Everything else
// is a static asset, answered before the Worker runs.
//
// No Node imports: this runs in the Workers runtime.

import { parseRange } from "../server/range";
import {
  type ReleasePin,
  releaseLayerId,
  releaseUrl,
} from "../server/releasePin";
import { layerPath } from "../src/layerUrls";

/** The part of the Cache API this uses (`caches.default` in a Worker). */
export type RangeCache = {
  match(key: string): Promise<Response | undefined>;
  put(key: string, res: Response): Promise<void>;
};

export type ReleaseDeps = {
  fetch: typeof fetch;
  /** On workers.dev the Cache API is there but stores nothing. */
  cache?: RangeCache;
  waitUntil?: (p: Promise<unknown>) => void;
};

/** Path the app fetches the pinned asset from (`layerPath` of its layer id). */
export function releasePath(pin: ReleasePin): string {
  return `/${layerPath(releaseLayerId(pin))}`;
}

function headersFor(pin: ReleasePin): Headers {
  return new Headers({
    "content-type": "application/octet-stream",
    "accept-ranges": "bytes",
    // The path carries the tag and the bytes are checked against the pin, so
    // a response never changes; PMTiles also compares the ETag across reads.
    etag: `"${pin.sha256}"`,
    "cache-control": "public, max-age=86400",
    "access-control-allow-origin": "*",
  });
}

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { "content-type": "text/plain" } });

/**
 * Answer a request for the pinned asset (the caller checked the path).
 * Ranges are checked against the pinned size before going upstream, and an
 * upstream answer whose total size is not the pinned one is a 502, so a
 * replaced release asset is never served under the pinned ETag.
 */
export async function serveRelease(
  req: Request,
  pin: ReleasePin,
  deps: ReleaseDeps,
): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD")
    return new Response(null, {
      status: 405,
      headers: { allow: "GET, HEAD" },
    });
  const headers = headersFor(pin);
  const range = parseRange(req.headers.get("range") ?? undefined, pin.bytes);
  if (range === "unsatisfiable")
    return new Response(null, {
      status: 416,
      headers: {
        "content-range": `bytes */${pin.bytes}`,
        "cache-control": "no-store",
      },
    });
  const { start, end } = range ?? { start: 0, end: pin.bytes - 1 };
  const length = end - start + 1;
  const status = range ? 206 : 200;
  headers.set("content-length", String(length));
  if (range) headers.set("content-range", `bytes ${start}-${end}/${pin.bytes}`);
  if (req.method === "HEAD") return new Response(null, { status, headers });

  // The Cache API keeps only full (200) responses, so each range is its own
  // key. The sha256 is in it so a re-pinned asset under the same tag never
  // mixes with ranges of the old bytes.
  const key = `${new URL(req.url).origin}${releasePath(pin)}?sha256=${pin.sha256}&bytes=${start}-${end}`;
  const hit = await deps.cache?.match(key);
  if (hit?.ok) return new Response(hit.body, { status, headers });

  let upstream: Response;
  try {
    upstream = await deps.fetch(releaseUrl(pin), {
      headers: range ? { range: `bytes=${start}-${end}` } : {},
    });
  } catch (e) {
    return text(
      502,
      `upstream fetch failed (${releaseLayerId(pin)}): ${String(e)}`,
    );
  }
  const expected = range
    ? upstream.status === 206 &&
      upstream.headers.get("content-range") ===
        `bytes ${start}-${end}/${pin.bytes}`
    : upstream.status === 200 &&
      upstream.headers.get("content-length") === String(pin.bytes);
  if (!expected) {
    await upstream.body?.cancel();
    return text(
      502,
      `upstream ${upstream.status} does not match release.json (${releaseLayerId(pin)})`,
    );
  }
  if (!range || !deps.cache)
    return new Response(upstream.body, { status, headers });
  const [toClient, toCache] = upstream.body
    ? upstream.body.tee()
    : [null, null];
  const put = deps.cache.put(
    key,
    new Response(toCache, { status: 200, headers: headersFor(pin) }),
  );
  if (deps.waitUntil) deps.waitUntil(put);
  return new Response(toClient, { status, headers });
}
