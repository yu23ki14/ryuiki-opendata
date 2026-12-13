// Worker entrypoint (cloudflare.config.ts). Static assets (dist/) are matched
// first; only requests with no asset reach this, and of those only the pinned
// release asset is answered (worker/release.ts), so this is not an open proxy.
import pinJson from "../release.json";
import type { ReleasePin } from "../server/releasePin";
import { releasePath, serveRelease } from "./release";

const pin: ReleasePin = pinJson;
const path = releasePath(pin);

export default {
  async fetch(
    req: Request,
    _env: unknown,
    ctx: { waitUntil(p: Promise<unknown>): void },
  ) {
    if (new URL(req.url).pathname !== path)
      return new Response("not found", {
        status: 404,
        headers: { "content-type": "text/plain" },
      });
    return serveRelease(req, pin, {
      // Not bare `fetch`: called as deps.fetch(), the runtime throws
      // "Illegal invocation" (wrong `this`).
      fetch: (input, init) => fetch(input, init),
      cache: (caches as unknown as { default: Cache }).default,
      waitUntil: (p) => ctx.waitUntil(p),
    });
  },
};
