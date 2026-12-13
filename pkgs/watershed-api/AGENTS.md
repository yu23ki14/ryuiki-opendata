# pkgs/watershed-api

The watershed reference service (issue #26): resolve watershed IDs by ID, name and location, as a REST API (`/v0/*`, OpenAPI 3.1 at `/v0/openapi.json`) and MCP (Streamable HTTP at `/mcp`, or stdio). Read-only, no auth, no rate limit. Catalog search stays in KUKAN; this only resolves watersheds.

## Stack

Node 24 + TypeScript (strict), deployed as a Cloudflare Worker (`cf` CLI, which bundles with Wrangler/esbuild; `nodejs_compat`). `pmtiles` + `@mapbox/vector-tile` read polygons, `polygon-clipping` stitches tile pieces, `@modelcontextprotocol/sdk` + `zod` for MCP. Tests: Vitest. `tsx` runs the local Node server and the stdio server.

## Commands (from the repo root)

```
pnpm watershed-api dev          # the Worker in workerd: http://localhost:5175/v0/meta, /mcp, /
pnpm watershed-api dev:node     # the same API routes as a Node server over the repo's data files (no `/`)
pnpm watershed-api mcp:stdio    # MCP over stdio for local clients
pnpm watershed-api typecheck
pnpm watershed-api test         # Vitest, no network (in-memory PMTiles fixture)
pnpm watershed-api verify       # typecheck + test + scripts/check-worker.mjs (bundles the Worker offline, ≤ 3 MB gzip; does not run it)
pnpm watershed-api deploy:dry   # Wrangler's bundle and size, no login
pnpm watershed-api deploy       # deploys ryuiki-watershed-api to production (cf profile ryuiki-od)
```

`WATERSHED_PMTILES=<URL or local file>` replaces the pinned release (e.g. a local `build:distribution` output).

## Layout

- `src/service.ts` — `WatershedService`: `meta`, `get`, `search`, `locate`, `intersect`, `geometry` (plus `overlaps`, used only by catalog-factory, not on REST/MCP). Each returns `{ status, body }`; **REST and MCP both call these, so their bodies are identical** (a test compares them). Every body, errors included, carries `id_version`, `id_status`, `source_version`, `credit`, `license` (`envelope`).
- `src/rest.ts` (routing, CORS), `src/mcp.ts` (4 tools + `watershed://{id}` + `info://watershed-id-spec`; stateless transport, a fresh server per request), `src/openapi.ts` (the spec of record; keep it in step with `rest.ts`).
- `src/watershedIndex.ts` — attribute index from `watershed_ids.csv` (+ `retired_ids.csv`): ancestors, children, search.
- `src/tiles.ts` — `PMTilesReader`: decodes the `watersheds` layer to lon/lat polygons. Boundary segments lying wholly in the tile buffer (clip edges) are dropped for distances.
- `src/load.ts` — builds the service from the repo's `data/watersheds/japan/`; PMTiles from the release pinned in `release.json`, read by HTTP Range (nothing is downloaded whole). `bytes`/`sha256` there are for humans bumping the pin; they are not checked at runtime.
- `src/worker.ts` + `cloudflare.config.ts` — the Worker: `/v0/*` → REST, `/mcp` → MCP, `/` → `public/index.html`; the CSV/JSON are inlined into the bundle, so nothing is read from disk. The CSVs are imported `with { type: "text" }` (esbuild), `public/index.html` by Wrangler's `.html` rule; `vitest.config.ts` mimics both. Each request gets `service.withTiles(reader.scoped())`: workerd refuses to settle one request's I/O promise in another, so `PMTilesReader` shares only settled tiles (256) and directories (128) (`SettledCache`) between requests, and keeps reads in flight and its `FetchSource` per reader. `scripts/check-worker.mjs` only bundles the Worker; it runs in workerd only under `dev` and after a deploy.
- `src/node.ts` adapts Node (req, res) to Web Request/Response for `scripts/serve.ts`; catalog-factory imports it too.

## How queries use the tiles

- `locate`: one z12 tile (z12 holds all 4 levels). Each unit is simplified on its own, so near a boundary levels can disagree: the longest parent→child chain wins (`deepestChain`), the list is filled from the index (so it always matches `catalog_tags`), and the disagreement sets `near_boundary`. When the tile edge is closer than the boundary found, the neighbouring tiles are read too (a tile drops boundary lying in its buffer). Outside every polygon → the nearest level-1 unit by boundary distance over 3×3 tiles, zooming out (12 → 10 → 8 → 6) until the hit is within one tile width. `near_boundary` = within 30 m (`NEAR_BOUNDARY_M`); the grid (~30 m) limits precision anyway.
- `intersect`: the highest zoom (≥ z9 and the level's `LEVEL_MINZOOM`) whose tiles over the input's bbox number ≤ 16; else 413. `overlaps` reads the same tiles and measures the area the input's polygons share with each unit (pieces clipped to their tile first, so buffers count once).
- `geometry`: bbox from the coarsest tiles holding the unit (the level's min zoom, deeper for units too small to survive there), padded by 4× that zoom's tolerance (coarse outlines lie inside the true one), then pieces at the highest zoom with ≤ 32 tiles, each clipped to its tile and unioned. `tolerance_m` says how coarse it is.
- A tile ID missing from the index → 500 `data_mismatch`: the PMTiles release and `watershed_ids.csv` are of different runs (`watersheds-japan-2026-12-01` still holds tile keys such as `n35e139-002`; `watersheds-japan-v0-2026-12-01` holds the codes). Whenever `watershed_ids.csv` changes, a human publishes a release from `build:distribution` on that merge and bumps `release.json` (tag, bytes, sha256 from `gh release view <tag> --json assets`) in the same PR.

## Deploy (Cloudflare Workers)

Production: `https://resolver.ryuiki.org`, a Workers Custom Domain of Worker `ryuiki-watershed-api` (`domains` in `cloudflare.config.ts`; `workersDev: false`, so it is the only public entry). Links and plugin manifests use this domain. Account: the ryuiki Cloudflare account, `cf` profile `ryuiki-od` (`cf auth activate ryuiki-od <checkout>` once, or `--profile ryuiki-od`); it also runs Toban's Workers and `ryuiki-toban-bridge`, do not touch them. No bindings, vars or secrets; limits are the Workers Paid defaults (30 s CPU, 10,000 subrequests). Logs: Workers Logs (`observability`). Deploying publishes the v0 IDs: a human decides that.

Moved from Vercel on 2026-12-13 (PR #62). Before the switch, every row of a comparison against the Vercel deploy matched in status and body (`/`, meta, openapi, get, 404, search, locate on land and at sea, intersect small/large/413, geometry of `830307` and `830307-5`, MCP `tools/list` and `tools/call`), except that geometry coordinates differ by ≤ 3e-14° (workerd's V8 Math vs Node 24's in the last bit; a local Node server matches Vercel exactly). CPU on Workers (ms, p50 / max; max = a cold isolate or uncached tiles): meta/get/openapi 0 / 1 (the first request of an isolate parses `watershed_ids.csv`: up to ~240), search 5 / 9, locate 4–6 / 82, MCP 8 / 34, intersect 4–164 / 295, geometry 267–364 / 522. Cold geometry of a level-1 basin makes ~35 fetches, ~70 subrequests (each GitHub release download is a redirect, which counts twice), so it needs Workers Paid: Free allows 10 ms CPU and 50 subrequests.

Rollback to Vercel (the Vercel project `ryuiki-resolver` still exists and serves its last production deployment, built from the Vercel build files that PR #62 removed):

1. Confirm `resolver.ryuiki.org` is still listed under the `ryuiki-resolver` project's Domains in Vercel; without it the recreated CNAME serves Vercel's 404 or a certificate error.
2. On a branch, remove `domains` from `cloudflare.config.ts` and update the config test in `test/worker.test.ts` in the same commit; deploy it with `pnpm watershed-api deploy` (profile `ryuiki-od`, never `toban`). Confirm in the dashboard that the custom domain is detached from the Worker, which also removes its DNS record.
3. Recreate the record the Worker replaced: `CNAME resolver.ryuiki.org → 067402fba526e1ec.vercel-dns-016.com`, DNS only (not proxied), TTL auto: `cf dns records create --profile ryuiki-od -z ryuiki.org --body '{"type":"CNAME","name":"resolver.ryuiki.org","content":"067402fba526e1ec.vercel-dns-016.com","proxied":false,"ttl":1}'`.
4. Check that `https://resolver.ryuiki.org/v0/meta` answers with `x-vercel-id`.

## Invariants

- v0 is a demo: `id_status` stays as the data says (`provisional`); tool descriptions and `/v0/meta` say it ends with v1. Do not build v0 → v1 mappings or permanent URIs on v0 (issue #26).
- Tool descriptions must tell clients not to parse IDs (use `parent_id`, `ancestors`, `pfafstetter`) and carry the urban-drainage caveat (a test checks).
- No database and no polygons in the function: attributes from the CSV, geometry only via Range reads of the release.
- Errors are JSON with the envelope too: uncaught failures (PMTiles Range reads) become 502 `upstream_error` in REST and MCP. Exceptions: `OPTIONS` (204, no body), `/v0/openapi.json` (credit as `x-credit`, `x-license`, …), and MCP protocol errors produced by the SDK.
- Tests never touch the network: use `test/fixture.ts` (in-memory PMTiles with real IDs over the committed CSV).
