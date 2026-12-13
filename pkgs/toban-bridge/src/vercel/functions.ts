/** Bundle entry for scripts/build.mjs (`.vercel/output/functions/api/bridge.func`). */

import { handle } from "../http";
import { toNodeHandler } from "../node";

export const bridgeHandler = toNodeHandler((request) => {
  // Vercel routes `/x` to `/api/bridge?__path=/x` (scripts/build.mjs); restore `/x`.
  const url = new URL(request.url);
  const path = url.searchParams.get("__path");
  if (path !== null) {
    url.searchParams.delete("__path");
    url.pathname = path;
  }
  return handle(new Request(url, request), process.env);
});
