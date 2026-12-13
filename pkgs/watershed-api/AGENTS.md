# pkgs/watershed-api

The watershed reference service (issue #26): resolve watershed IDs by ID, name and location, as a REST API (`/v0/*`, OpenAPI 3.1 at `/v0/openapi.json`) and MCP (Streamable HTTP at `/mcp`, or stdio). Read-only, no auth, no rate limit. Catalog search stays in KUKAN; this only resolves watersheds.

## Stack

Node 24 + TypeScript (strict), Vercel Functions via the Build Output API (esbuild bundles, so Vercel never compiles our TypeScript: TS 7 has no compiler API and our imports have no extensions). The same code also builds as a Cloudflare Worker (`cf` CLI + Wrangler), deployed but not production (see Deploy). `pmtiles` + `@mapbox/vector-tile` read polygons, `polygon-clipping` stitches tile pieces, `@modelcontextprotocol/sdk` + `zod` for MCP. Tests: Vitest. `tsx` runs the local server and the stdio server.

## Commands (from the repo root)

```
pnpm watershed-api dev          # http://localhost:5175/v0/meta, /mcp (same routes as the deploy)
pnpm watershed-api mcp:stdio    # MCP over stdio for local clients
pnpm watershed-api typecheck
pnpm watershed-api test         # Vitest, no network (in-memory PMTiles fixture)
pnpm watershed-api build        # .vercel/output/ (Build Output v3): functions/api/{v0,mcp}.func, static/, config.json
pnpm watershed-api verify       # typecheck + test + build + scripts/check-build.mjs (runs the built functions behind config.json's routes) + scripts/check-worker.mjs (bundles the Worker offline, ≤ 3 MB gzip)
pnpm watershed-api dev:worker   # the Worker in workerd: http://localhost:5178
pnpm watershed-api deploy:worker:dry   # Wrangler's bundle and size, no login
pnpm watershed-api deploy:worker       # deploys ryuiki-watershed-api (cf profile ryuiki-od)
```

`WATERSHED_PMTILES=<URL or local file>` replaces the pinned release (e.g. a local `build:distribution` output).

## Layout

- `src/service.ts` — `WatershedService`: `meta`, `get`, `search`, `locate`, `intersect`, `geometry` (plus `overlaps`, used only by catalog-factory, not on REST/MCP). Each returns `{ status, body }`; **REST and MCP both call these, so their bodies are identical** (a test compares them). Every body, errors included, carries `id_version`, `id_status`, `source_version`, `credit`, `license` (`envelope`).
- `src/rest.ts` (routing, CORS), `src/mcp.ts` (4 tools + `watershed://{id}` + `info://watershed-id-spec`; stateless transport, a fresh server per request), `src/openapi.ts` (the spec of record; keep it in step with `rest.ts`).
- `src/watershedIndex.ts` — attribute index from `watershed_ids.csv` (+ `retired_ids.csv`): ancestors, children, search.
- `src/tiles.ts` — `PMTilesReader`: decodes the `watersheds` layer to lon/lat polygons. Boundary segments lying wholly in the tile buffer (clip edges) are dropped for distances.
- `src/load.ts` — builds the service from the repo's `data/watersheds/japan/`; PMTiles from the release pinned in `release.json`, read by HTTP Range (nothing is downloaded whole). `bytes`/`sha256` there are for humans bumping the pin; they are not checked at runtime.
- `src/vercel/functions.ts` — the function entries; the CSV/JSON are inlined into the bundle (`loader: text`), so nothing is read from disk. `scripts/build.mjs` writes the routes (`/v0/*` → `/api/v0?__path=*`, `/mcp` → `/api/mcp`); `src/node.ts` adapts Node (req, res) to Web Request/Response for these and for `scripts/serve.ts` (catalog-factory imports it too).
- `src/worker.ts` + `cloudflare.config.ts` — the Worker: same routes plus `/` (the landing page). The CSVs are imported `with { type: "text" }` (esbuild), `public/index.html` by Wrangler's `.html` rule; `vitest.config.ts` mimics both. Each request gets `service.withTiles(reader.scoped())`: workerd refuses to settle one request's I/O promise in another, so `PMTilesReader` shares only settled tiles (256) and directories (128) (`SettledCache`) between requests, and keeps reads in flight and its `FetchSource` per reader. `scripts/check-worker.mjs` only bundles the Worker; it runs in workerd only under `dev:worker` and after a deploy.

## How queries use the tiles

- `locate`: one z12 tile (z12 holds all 4 levels). Each unit is simplified on its own, so near a boundary levels can disagree: the longest parent→child chain wins (`deepestChain`), the list is filled from the index (so it always matches `catalog_tags`), and the disagreement sets `near_boundary`. When the tile edge is closer than the boundary found, the neighbouring tiles are read too (a tile drops boundary lying in its buffer). Outside every polygon → the nearest level-1 unit by boundary distance over 3×3 tiles, zooming out (12 → 10 → 8 → 6) until the hit is within one tile width. `near_boundary` = within 30 m (`NEAR_BOUNDARY_M`); the grid (~30 m) limits precision anyway.
- `intersect`: the highest zoom (≥ z9 and the level's `LEVEL_MINZOOM`) whose tiles over the input's bbox number ≤ 16; else 413. `overlaps` reads the same tiles and measures the area the input's polygons share with each unit (pieces clipped to their tile first, so buffers count once).
- `geometry`: bbox from the coarsest tiles holding the unit (the level's min zoom, deeper for units too small to survive there), padded by 4× that zoom's tolerance (coarse outlines lie inside the true one), then pieces at the highest zoom with ≤ 32 tiles, each clipped to its tile and unioned. `tolerance_m` says how coarse it is.
- A tile ID missing from the index → 500 `data_mismatch`: the PMTiles release and `watershed_ids.csv` are of different runs (`watersheds-japan-2026-12-01` still holds tile keys such as `n35e139-002`; `watersheds-japan-v0-2026-12-01` holds the codes). Whenever `watershed_ids.csv` changes, a human publishes a release from `build:distribution` on that merge and bumps `release.json` (tag, bytes, sha256 from `gh release view <tag> --json assets`) in the same PR.

## Deploy (Vercel)

Production: `https://resolver.ryuiki.org` (custom domain on the Vercel project). Links and plugin manifests use this domain, never `*.vercel.app`.

A separate Vercel project from `map-preview`: Root Directory `pkgs/watershed-api`, "Include files outside the root directory" on (the bundle inlines `../../data/watersheds/japan`), Framework Other, Node 24; `vercel.json` sets `pnpm build`, which leaves `.vercel/output/` for Vercel to deploy as-is. No secrets. Deploying publishes the v0 IDs: a human decides that.

## Cloudflare Worker (deployed, not production)

Worker `ryuiki-watershed-api` on the ryuiki Cloudflare account (`cf` profile `ryuiki-od`; the account also runs Toban's Workers and `ryuiki-toban-bridge`, do not touch them), served only at its `workers.dev` URL. No bindings, vars or secrets. Its responses match production's (status and body; geometry coordinates differ by ≤ 1.5e-14° from workerd's Math).

It stays off `resolver.ryuiki.org` because the account is on Workers **Free** (10 ms CPU, 50 subrequests per request), measured 2026-12-13 (CPU ms, p50 / max over 8–16 requests, max = a cold isolate or uncached tiles):

| request                                                                                                                               | CPU p50 / max |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `/`, `/v0/meta` (warm), `/v0/openapi.json`, `/v0/watersheds/{id}`                                                                     | 0 / 1         |
| first request of an isolate (parses `watershed_ids.csv`; building the index at module scope instead still put 240 ms on that request) | 120–240       |
| `/v0/watersheds?q=`                                                                                                                   | 4 / 6         |
| `/v0/locate`                                                                                                                          | 1–4 / 48      |
| `POST /mcp` (`tools/list`, `find_watershed_by_location`)                                                                              | 3 / 29        |
| `POST /v0/intersect`                                                                                                                  | 2–6 / 412     |
| `/v0/watersheds/{id}/geometry`                                                                                                        | 19–104 / 387  |

Geometry of a level-1 basin (`830307`) needs more than 50 subrequests (up to 32 tiles plus directories, and each GitHub release download is a redirect, which counts twice), so it is a 502 `upstream_error` on Free; a level-4 unit fails the same way on a cold isolate. No request hit error 1102 in these runs, but that is Cloudflare's leniency, not headroom. Moving the domain needs Workers Paid (or fewer, cheaper reads); then add `domains: ["resolver.ryuiki.org"]` to `cloudflare.config.ts`, delete the CNAME to Vercel first (`cf deploy` only creates the record when the hostname has none; the hostname is down until the deploy finishes), deploy, and compare with the Vercel deploy. Rollback: remove `domains`, redeploy, confirm the custom domain is detached from the Worker (dashboard or the Workers domains API), recreate the CNAME.

## Invariants

- v0 is a demo: `id_status` stays as the data says (`provisional`); tool descriptions and `/v0/meta` say it ends with v1. Do not build v0 → v1 mappings or permanent URIs on v0 (issue #26).
- Tool descriptions must tell clients not to parse IDs (use `parent_id`, `ancestors`, `pfafstetter`) and carry the urban-drainage caveat (a test checks).
- No database and no polygons in the function: attributes from the CSV, geometry only via Range reads of the release.
- Errors are JSON with the envelope too: uncaught failures (PMTiles Range reads) become 502 `upstream_error` in REST and MCP. Exceptions: `OPTIONS` (204, no body), `/v0/openapi.json` (credit as `x-credit`, `x-license`, …), and MCP protocol errors produced by the SDK.
- Tests never touch the network: use `test/fixture.ts` (in-memory PMTiles with real IDs over the committed CSV).
