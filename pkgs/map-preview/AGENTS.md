# pkgs/map-preview

Viewer that overlays watershed outputs (GeoJSON and PMTiles) on a base map. Runs locally (`dev`, which also shows local scratch outputs) and deploys to Cloudflare Workers as static assets plus a small Worker (`run deploy`, published data only).

## Stack

Vite + React + TypeScript + MapLibre GL, with the `pmtiles` MapLibre protocol for `*.pmtiles`. The Cloudflare Vite plugin (`cloudflare.config.ts`) builds the static assets and the Worker (`worker/`), and runs the Worker in `dev` / `vite preview` too. Base map: MapTiler `streets-v2` (key in `VITE_MAPTILER_KEY`; copy `.env.example` to `.env.local`). Without a key the app falls back to OSM raster tiles (`tile.openstreetmap.org`: light local use only, never a public site), so a deploy build (`MAP_PREVIEW_DEPLOY` set by `run deploy`) fails on purpose without the key; local/CI builds may omit it. With MapTiler, a MapTiler logo is shown on the map (their terms).

## Commands (from the repo root)

```
pnpm map-preview dev        # http://localhost:5174
pnpm map-preview typecheck
pnpm map-preview test       # Vitest
pnpm map-preview build      # cf build → pkgs/map-preview/.cloudflare/output/v1/ (assets + Worker bundle)
pnpm map-preview verify     # typecheck + test + cf build + scripts/check-dist.mjs (what verify.sh runs; offline)
pnpm map-preview run deploy # check-release + build (key required) + check-dist + cf deploy --prebuilt
```

## How it finds data

- The app fetches `/__layers/index.json` (list) and `/__layers/<id>` (file; `layerPath` in `src/layerUrls.ts`). `vite.config.ts` provides both paths:
  - `dev`: a middleware lists every `*.geojson` and `*.pmtiles` under the repo-root `data/watersheds/` (published, committed), `out/` and `pkgs/*/out/` (local, gitignored), e.g. `pkgs/generate-watershed-polygon/out/japan/dist/watersheds.pmtiles` from `build:distribution`. `resolveLayer` serves only listed files, with HTTP Range (`parseRange`), which PMTiles needs.
  - `build`: writes the same paths into the static assets (`.cloudflare/output/v1/workers/default/assets/`): `*.geojson` from `data/watersheds/` **only** (`findLayers` defaults to published-only; the dev server opts in with `{ local: true }`), and an index that also lists the release asset pinned in `release.json`, which the Worker serves (below). A deploy never contains scratch outputs, and works with no GeoJSON at all. `scripts/check-dist.mjs` checks the result, including the Workers static-asset limits (25 MiB a file, 20,000 files).
- GeoJSON can also be dropped onto the page.
- PMTiles: the vector layer, levels (`level_minzoom`), bounds and credit come from the archive's metadata (`src/pmtiles.ts`). Deeper levels exist only from their `level_minzoom` on, so the sidebar says from which zoom the selected level appears.
- URL: `?layer=<id>` (repeatable) loads only those layers, `?level=<n>` picks the level, and the camera lives in the hash (`#zoom/lat/lng`; with one, loading does not refit the map). Handy for links and headless screenshots.
- Features are coloured by `watershed_id` (stable hash: `colorFor` for GeoJSON, the equivalent MapLibre expression `colorExpression` for tiles; a test checks they agree). If they carry a numeric `level`, a level selector appears: the selected level is filled with thin outlines, and every shallower (parent) level is drawn as thick lines on top (`levelView`). The default is the second-shallowest level. Clicking shows the properties (keys starting with `_` are hidden).

## Release asset (PMTiles on the deploy)

GitHub release downloads send no CORS headers, so the browser cannot read them directly, and the asset (about 36 MiB) is over the Workers static-asset limit. So the Worker (`worker/index.ts` → `worker/release.ts`) answers `/__layers/release/<tag>/<asset>` for the one asset pinned in `release.json` (`repo`, `tag`, `asset`, `bytes`, `sha256`) and nothing else: it checks the Range against the pinned size, fetches that range from the GitHub release download, and returns a 502 when GitHub's total size is not the pinned one or GitHub cannot be reached. The ETag is the pinned sha256. Each range is kept in the Cache API (custom domain only; it does nothing on `workers.dev`).

- `run deploy` first runs `scripts/check-release.ts`: it downloads the asset (cached in `node_modules/.cache/map-preview/`) and checks size and sha256, so a wrong pin or a replaced asset stops the deploy. The Worker itself can only check the size. CI never downloads it.
- To bump it after a new release is published: `gh release view <tag> --json assets` gives `size` and `digest` (sha256); update all of `release.json` in one PR, then deploy. Publishing a release and deploying it are human decisions.
- Never commit `*.pmtiles` (gitignored).

## Credits

- Each layer's attribution comes from its GeoJSON top-level `metadata` or the PMTiles metadata (`credit`, `license`, `source_url`, written by the pipeline) via `attributionFor`, which escapes everything because MapLibre renders it as HTML. The MapTiler style brings `© MapTiler © OpenStreetMap contributors` itself.
- A published layer without `metadata.credit` shows no credit: fix the pipeline, not the viewer.

## Deploy (Cloudflare Workers)

- Worker `ryuiki-map-preview` on the ryuiki Cloudflare account (`cf` auth profile `ryuiki-od`: `cf auth activate ryuiki-od <checkout>` once, or `--profile ryuiki-od`; the account also runs other Workers, do not touch them). Production: `https://map.ryuiki.org`, a Workers Custom Domain from `domains` in `cloudflare.config.ts` (the deploy created its DNS record and certificate), plus the `workers.dev` URL (`workersDev: true`). Links use `map.ryuiki.org`, never `*.workers.dev`.
- Deploy from a checkout: `pnpm map-preview run deploy` (not `pnpm map-preview deploy`, which is pnpm's own `deploy` command). The MapTiler key is a build-time value baked into the bundle: put `VITE_MAPTILER_KEY` in `pkgs/map-preview/.env.local` (gitignored; same key as before) and keep it restricted to `https://map.ryuiki.org` in the MapTiler dashboard (it ships to the browser). Deploying publishes `data/watersheds/` and the pinned release asset: a human decides that, as with any data release.
- Rollback: redeploy an earlier commit, or point all traffic back at an earlier version: `cf workers deployments create --worker ryuiki-map-preview --strategy percentage --versions '[{"version_id":"<uuid>","percentage":100}]'` (version ids from the `versions` of `cf workers deployments list --worker ryuiki-map-preview`). Until 2026-12-13 the site was a Vercel project (custom domain removed, project kept); to go back to it, remove `map.ryuiki.org` from `domains` and redeploy (the Custom Domain and its record go away), then recreate the DNS record `map.ryuiki.org CNAME ee37faef06c0a032.vercel-dns-016.com` (not proxied) in the `ryuiki.org` zone.
- Logs: Workers Logs is on (`observability`); `cf observability tail --worker ryuiki-map-preview` streams them.

## Invariants

- `dev` serves maplibre-gl unbundled, so it hides bundling bugs (a missing worker left the first deploy blank). Check map changes on `vite preview` of a build too (it runs the built Worker); `setWorkerUrl` in `App.tsx` and `check-dist.mjs` keep the MapLibre worker emitted.
- Pipelines write viewer-ready WGS84 GeoJSON (with `metadata` credit) into one of those directories; this viewer must keep working without code changes when a new output appears.
- Keep pure logic in `src/decorate.ts` / `src/layerUrls.ts` / `src/pmtiles.ts` / `src/viewParams.ts` / `server/layers.ts` / `server/release.ts` / `worker/release.ts` with tests; `App.tsx` and `worker/index.ts` stay thin. Code the Worker bundles (`worker/`, `server/range.ts`, `server/releasePin.ts`, `src/layerUrls.ts`) has no Node imports.
- Keep tile-layer expressions flat: a nested `let`/`var` colour expression passed Vitest but left MapLibre's tile workers stuck on "loading". Check PMTiles changes in a browser, not only in tests.
