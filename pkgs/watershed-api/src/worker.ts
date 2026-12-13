/**
 * Cloudflare Workers entry (`cloudflare.config.ts`): `/v0/*` → REST,
 * `/mcp` → MCP, `/` → the landing page. The attribute files are bundled into
 * the script, so nothing is read from disk; polygons come from the pinned
 * PMTiles release by HTTP Range, as everywhere else.
 */

import metadata from "../../../data/watersheds/japan/metadata.json" with {
  type: "json",
};
import retiredCsv from "../../../data/watersheds/japan/retired_ids.csv" with {
  type: "text",
};
import watershedCsv from "../../../data/watersheds/japan/watershed_ids.csv" with {
  type: "text",
};
import indexHtml from "../public/index.html";
import { serviceFromData } from "./load";
import { handleMcp } from "./mcp";
import { handleRest } from "./rest";
import type { WatershedService } from "./service";
import { PMTilesReader } from "./tiles";

let service: WatershedService | undefined;

/**
 * The index is built once per isolate; the tile reader is fresh per request
 * (sharing settled tiles and directories), because workerd refuses to settle
 * a promise of one request in another (see PMTilesReader).
 */
const forRequest = (): WatershedService => {
  service ??= serviceFromData({ watershedCsv, retiredCsv, metadata });
  return service.tiles instanceof PMTilesReader
    ? service.withTiles(service.tiles.scoped())
    : service;
};

export async function route(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/mcp" || pathname === "/mcp/")
    return handleMcp(request, forRequest());
  if (pathname === "/v0" || pathname.startsWith("/v0/"))
    return handleRest(request, forRequest());
  if (pathname === "/" || pathname === "/index.html")
    return new Response(indexHtml, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  return new Response("Not Found", { status: 404 });
}

export default {
  fetch(request: Request): Promise<Response> {
    return route(request);
  },
};
