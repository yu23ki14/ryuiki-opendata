/**
 * Cloudflare Workers entry (`cloudflare.config.ts`). The attribute files are
 * inlined as text, as in the Vercel bundle, so the Worker reads nothing from
 * disk. Settings come from the Worker's `env` (plain vars), not process.env.
 *
 * Never log request URLs here: `/mcp/<token>` carries a credential (and the
 * Worker's logs are off for the same reason; see AGENTS.md > Deploy).
 */

import { releaseInfo, serviceFromData } from "@ryuiki/watershed-api/src/load";
import metadata from "../../../data/watersheds/japan/metadata.json" with {
  type: "json",
};
// `type: "text"` makes Wrangler's esbuild inline them (it has no CSV rule).
import retiredCsv from "../../../data/watersheds/japan/retired_ids.csv" with {
  type: "text",
};
import watershedCsv from "../../../data/watersheds/japan/watershed_ids.csv" with {
  type: "text",
};
import indexHtml from "../public/index.html" with { type: "text" };
import type { Factory } from "./factory";
import { handle } from "./http";
import { kukanConfigFrom, makeFactory } from "./setup";

/** Plain vars of the Worker (`cloudflare.config.ts`); all optional. */
export type Env = {
  KUKAN_URL?: string;
  KUKAN_ORG?: string;
  WATERSHED_PARQUET?: string;
  TAG_MIN_OVERLAP_RATIO?: string;
  TAG_MIN_OVERLAP_M2?: string;
};

// Parsing the 24k-row attribute CSV takes ~100 ms: do it in the global scope
// (the Worker's startup), never inside a request's 10 ms CPU budget.
// The PMTiles are always the pinned release: passing its URL keeps
// watershed-api from reading process.env.WATERSHED_PMTILES (nodejs_compat
// fills process.env from the Worker's vars).
const watersheds = serviceFromData(
  { watershedCsv, retiredCsv, metadata },
  releaseInfo().url,
);

// One Factory per isolate and settings: it keeps the parquet / PMTiles
// metadata between requests.
let shared: { key: string; factory: Factory } | undefined;

export function factoryFor(env: Env): Factory {
  const key = JSON.stringify([
    env.KUKAN_URL,
    env.KUKAN_ORG,
    env.WATERSHED_PARQUET,
    env.TAG_MIN_OVERLAP_RATIO,
    env.TAG_MIN_OVERLAP_M2,
  ]);
  if (shared?.key !== key)
    shared = {
      key,
      factory: makeFactory(
        watersheds,
        kukanConfigFrom(env),
        env.WATERSHED_PARQUET || undefined,
      ),
    };
  return shared.factory;
}

/** The landing page (Vercel serves `public/` as static files). */
function page(request: Request): Response | undefined {
  const { pathname } = new URL(request.url);
  if (pathname !== "/" && pathname !== "/index.html") return undefined;
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  return new Response(request.method === "HEAD" ? null : indexHtml, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return page(request) ?? handle(request, factoryFor(env));
  },
};
