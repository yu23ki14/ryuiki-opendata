# pkgs/catalog-factory

The KUKAN registration factory (plan: `docs/catalog-factory-plan.md`, issues #31–#33): a remote MCP server (Streamable HTTP) that is the factory's only entry point. Agents do the data work in their own environment; this server hands out the rules (the guide), the authoritative watershed polygon, and (#33) writes private KUKAN drafts with the caller's own KUKAN token. No LLM calls inside tools, no data processing, no publish/delete.

## Stack

Node 24 + TypeScript (strict), deployed as a Cloudflare Worker (`cloudflare.config.ts`, `src/worker.ts`, built by `cf` / Wrangler); local dev runs the same routes in Node (`scripts/serve.ts`). `@modelcontextprotocol/sdk` + `zod`, `hyparquet` + `hyparquet-compressors` (ZSTD) read the released GeoParquet by HTTP Range. Watershed attributes, ID rules and the Node adapter come from `@ryuiki/watershed-api` (workspace dependency: a change there re-runs this package's verify). Tests: Vitest.

## Commands (from the repo root)

```
pnpm catalog-factory dev        # http://localhost:5176/mcp, /mcp/<token>, /geometry/<id>.geojson
pnpm catalog-factory typecheck
pnpm catalog-factory test       # Vitest, no network (test/fixtures/watersheds-sample.parquet)
pnpm catalog-factory verify     # typecheck + test + cf build + scripts/check-worker.mjs (runs the Worker bundle in local workerd, no network)
pnpm catalog-factory dev:worker # the Worker in local workerd: http://localhost:5178
pnpm catalog-factory run deploy:dry   # bundle size, no login
pnpm catalog-factory run deploy       # cf deploy to production (see Deploy); `run` is required, `pnpm <alias> deploy` is pnpm's own built-in
```

`WATERSHED_PARQUET=<URL or local file>` replaces the release parquet (`gh release download <tag> -p watersheds.parquet` for offline work). `KUKAN_URL` (e.g. `http://localhost:3000`) and `KUKAN_ORG` (default `ryuiki-opendata`) say where the write tools write; without `KUKAN_URL` they answer 503 `no_kukan`. `TAG_MIN_OVERLAP_RATIO` (default 0.01) and `TAG_MIN_OVERLAP_M2` (default 100) set when `tag_watersheds` treats a unit as only touching the data.

## Layout

- `src/mcp.ts` — tools `read_guide`, `get_watershed_geometry`, and the write tools `create_or_update_draft`, `get_upload_url`, `complete_upload`, `tag_watersheds`, `validate_draft`; resource `guide://registration`; `handleMcp` builds a fresh server per request with a `RequestContext` (`kukanToken()` throws `MissingTokenError` when none was sent).
- `src/token.ts` — the KUKAN token from `Authorization: Bearer` or `/mcp/<token>` (both → same value; two different ones → 400).
- `src/guide.ts` — the guide text and the limits it states. `src/rules.ts` (`validatePackage`) checks the same rules' _form_: change both together. **Licence judgement is not in the tools** (decided 2026-12-01): which KUKAN licence ID a source gets is the agent's call by the guide's rule, made without asking the user (decided 2026-12-13: any licence may be registered, the catalog is not open to everyone), and the reviewer checks it before publishing — do not add licence allow/deny checks to `validate_draft` or the writer. `validate_draft` only checks that `licenseId` is one of `KUKAN_LICENSES` (`src/guide.ts`, from the test KUKAN's `/api/3/action/license_list`; re-check it when KUKAN moves) and not `notspecified`. The guide states the licence rule in general terms only: no licence ID per source, provider or site (decided 2026-12-13); per-source notes hold only non-licence caveats (credit format, size, API limits).
- `src/kukan.ts` — `KukanClient`, the `/api/v1` routes used (camelCase; `extras` is an object; a draft PUT is partial but replaces `extras` whole, so the writer always sends the merged object). Never add publish/delete/purge or `/api/3`. The caller's token goes in `X-KUKAN-API-Key`; the factory sends no `Authorization` (`test/fakeKukan.ts` refuses one).
- `src/writer.ts` — `Writer`: KUKAN's `PUT /packages/{id}` also updates _active_ packages (as a full replacement), so every PUT re-reads the draft right before it and sends the whole body (name, title, notes, licenseId, ownerOrg, extras). Any org editor may update another contributor's factory draft (KUKAN's draft access); `creatorUserId` stays the first author. Every write first refuses a published package of that name (409 `published`) or a draft without `extras.factory` (409 `not_factory_draft`). `ownerOrg` and `factory` are set by the server, `licenseId` by the agent (`license_id`, default `CC-BY-4.0`, kept on later updates); `watershed_ids`/`watershed_id_version`/`watershed_tagging`/`clip_watershed_ids` only by `tag_watersheds`. KUKAN sets `creatorUserId` from the caller's token. Resources carry `extras.factory_role` (`data` / `processing_record`).
- `tag_watersheds`: every call replaces all the tags (never merges), so the same call is idempotent. `clip` must name every clip unit in `watershed_ids` (array; one string still accepted, as is the old `watershed_id`; other taggings must not) → the union of those units + ancestors, never computed from the extent; the IDs must exist and share one version, the data must touch them, and vertices > `CLIP_TOLERANCE_M` (+ the tile outline's tolerance) outside their union are a warning; the IDs go to `extras.clip_watershed_ids` (`validate_draft` errors without it). `point`/`admin-overlap`: level by level while exactly one unit holds the data (several level-1 systems → all of them), dropping units that share < 1 % of the data's area or < 100 m² except the one sharing most, and never units a point or line touches (watershed-api's `overlaps`; `TAG_MIN_OVERLAP_RATIO`/`TAG_MIN_OVERLAP_M2` override), reported as `excluded`; `max_level` caps the depth (a point gets the deepest unit otherwise, wrong for a municipal table); past `TAG_TIME_BUDGET_MS` the call is refused (504 `timeout`, nothing written) so tags never depend on the clock. Large data (KUKAN serves `/json` up to 32 MB; on 413/5xx the writer reads `/download` without following redirects, one 12 s timeout for both, ≤ 64 MB streamed; a 3xx is 400 `external_resource`; coordinates outside lon/lat ranges are 400) first goes through `src/footprint.ts`: ≤ `FOOTPRINT_MAX_VERTICES` vertices, polygons rasterized into disjoint rectangles, points snapped, lines simplified (`simplified_m` = cell size; a 14 MB 小地域-like file took ~1 s against the real release). Uses watershed-api's `intersect`/`overlaps`/`geometry` (PMTiles).
- `src/geometry.ts` — `GeometryReader`: finds the row group whose `bbox` statistics contain the unit's outlet (from `watershed_ids.csv`), reads its `watershed_id` chunk, then the one row. `areaKm2` uses pyflwdir's sphere (R = 6,371,000 m), so it equals `area_km2` for the cell outlines.
- `src/factory.ts` — `Factory`: `geometryInfo` (tool body: `geojson_url`, the parquet URL, `clip_geometry`, `clip_credit`), `geometryFeature` (the GeoJSON). `src/http.ts` routes; `src/setup.ts` wires the release and reads the settings from an env object (runs in Node and workerd); `src/load.ts` adds the Node defaults (local parquet files, process.env); `src/worker.ts` is the Worker entry (it must not import `src/load.ts`: hyparquet's workerd build has no `asyncBufferFromFile`).
- The outlet assumption holds for every unit of `watersheds-japan-v0-2026-12-01` (24,551/24,551 outlets inside their row group's bbox, checked 2026-12-01). When the pin moves, re-check it; a miss shows up as 500 `data_mismatch`.
- The parquet is the one in the release `pkgs/watershed-api/release.json` pins (same run as its PMTiles and the committed CSV). Bump that pin and both servers move together.
- `test/fixtures/watersheds-sample.parquet` — 15 rows cut from the release by `test/fixtures/make_fixture.py` (row group 0 is a false candidate on purpose). Committed by a `.gitignore` exception; regenerate it instead of editing.

## Connecting a client

The token is the contributor's own KUKAN API token (KUKAN UI → API tokens; give it an expiry). It is never a tool argument.

- **Claude Code**: `claude mcp add --transport http ryuiki-factory https://od-factory.ryuiki.org/mcp --header "Authorization: Bearer <KUKAN token>"` (Codex and other clients that take headers: the same header).
- **Claude Chat (web) / Cowork**: Settings → Connectors → Add custom connector. As of 2026-12, the "Request headers" section of that dialog is a beta that only some organizations see, with header names approved by Anthropic ([docs](https://claude.com/docs/connectors/custom/remote-mcp)). If you see it, choose "No sign-in" and add `Authorization: Bearer <KUKAN token>`; otherwise register `https://od-factory.ryuiki.org/mcp/<KUKAN token>` as the URL. The URL is then a credential: do not share it or screenshot it.

## Trying it against a local KUKAN

The test KUKAN is disposable and may hold v0 IDs. In a KUKAN checkout (v0.51.1): `docker compose up -d postgres minio minio-init opensearch`, `pnpm --filter @kukan/db db:migrate`, `pnpm build` (dev mode needs the packages' `dist/`), `pnpm dev` (API at `http://localhost:3000`, MinIO presigned URLs at `localhost:9000`). Create users with `KUKAN_USER_PASSWORD=… pnpm db:create-user --email … --name … [--role sysadmin]`; API tokens can only be made from a signed-in session (`POST /api/auth/sign-in/email`, then `POST /api/v1/api-tokens` with the cookie). As the sysadmin, `POST /api/v1/organizations {"name":"ryuiki-opendata"}` and add the contributor with `POST /api/v1/organizations/ryuiki-opendata/members {"user_id","role":"editor"}`. Then `KUKAN_URL=http://localhost:3000 pnpm catalog-factory dev` and connect with the contributor's token.

## Deploy

- **CI**: merging to `main` deploys this Worker when its code or `@ryuiki/watershed-api` changes (`.github/workflows/deploy.yml`; root `AGENTS.md` > Deploy). It deploys `cloudflare.config.ts` as is, so observability stays off.

Production: `https://od-factory.ryuiki.org`, a Workers Custom Domain on the Worker `ryuiki-catalog-factory` (since 2026-12-13). Links and plugin manifests use this domain. The Worker is on the ryuiki Cloudflare account (`cf` auth profile `ryuiki-od`; the account also runs Toban's Workers and `ryuiki-toban-bridge`, do not touch them), on **Workers Paid**. `workersDev` is off, so the domain is the only public entry and the zone's rate limit covers it. Deploying publishes the v0 IDs and the factory: a human decides that.

- **Deploy**: `pnpm catalog-factory run deploy`. `cloudflare.config.ts` holds everything: `domains`, `limits.cpuMs` 30 s CPU (the Paid default; workerd has no wall-clock cap for HTTP requests, and `tag_watersheds` starts no level after its 15 s wall-clock budget), and the plain vars (`KUKAN_URL` = the test KUKAN `https://catalog.ryuiki.org`; never the production KUKAN while IDs are v0). No secret: tokens come with each request. The presigned upload URLs KUKAN returns must be reachable by agents (they PUT to them directly).
- **Bundle**: the attribute CSVs and `public/index.html` are inlined (`with { type: "text" }`; ~830 KiB gzip), and the CSV index is built in the global scope (Worker startup ~200 ms), not per request.
- **Rollback**: redeploy a previous Worker version — `cf workers versions list --worker ryuiki-catalog-factory`, then `cf workers deployments create` with that version at 100 % (or the dashboard's Deployments tab). The domain stays attached.
- **Rate limit**: the ryuiki.org zone's `http_ratelimit` rule "catalog-factory: per-IP rate limit…" blocks with 429 for 10 s (mitigation timeout) when an IP (per colo) sends more than 20 requests in 10 s to `od-factory.ryuiki.org` `/mcp*` or `/geometry*`. The zone is on the Free plan, which allows one rule with a 10 s period only (an average of 120 / 60 s). Checked live 2026-12-13: 429 from the 21st request.
- **DNS**: deleting a DNS record is refused to agents by the permission system; ask a human.
- **Not yet checked in workerd**: a real write (`tag_watersheds` point and clip, `validate_draft`) with a contributor's token — the PMTiles path through watershed-api's `FetchSource`, which `scripts/check-worker.mjs` does not run. Check it with the first real registration and roll back if it fails.

CPU per request (5 runs each, 2026-12-13; it does not fit Workers Free's 10 ms, hence Paid):

| Request                                                                                             | CPU ms                               |
| --------------------------------------------------------------------------------------------------- | ------------------------------------ |
| MCP `initialize`, `tools/list`, `read_guide`, `get_watershed_geometry`, write tools without a token | 1–10 (first request after deploy 20) |
| `GET /geometry/010001.geojson` (11 km², 21 KB)                                                      | 23–79                                |
| `GET /geometry/830307.geojson` (相模川, 300 KB)                                                     | 158–177                              |
| `GET /geometry/830303.geojson` (利根川, 1.1 MB)                                                     | 732–968                              |
| `tag_watersheds`                                                                                    | not measured yet (needs a token)     |

Parquet decoding (ZSTD + WKB) and GeoJSON output dominate.

**Logs**: observability is off (`cloudflare.config.ts`, asserted by `test/worker.test.ts`). Workers Logs' invocation logs, traces and Issues record the full request URL — `/mcp/<token>` included; only query strings can be redacted — so do not turn them on, add Logpush or a Tail Worker, and do not stream real-time logs (`cf observability tail`, `wrangler tail`, the dashboard's live logs: they show full URLs whatever the setting). Tokens must still expire. To measure CPU, deploy a copy under a throwaway Worker name with `workersDev: true`, no `domains` and observability on, send only token-less requests, read `$workers.cpuTimeMs` (`cf o11y telemetry query --view events`, filter `$metadata.service`), then delete the copy.

## Invariants

- Never log request URLs or paths (`/mcp/<token>` is a credential), never put the token in a tool result, never store the token.
- Polygons are never simplified here; the tool returns where to GET them, not the polygon (models should not carry geometry).
- The guide says what a draft must satisfy, never how to make it (no per-source recipes).
- Tests never touch the network or KUKAN: `test/fakeKukan.ts` is an in-memory KUKAN (draft access, creatorUserId, extras replaced on PUT, presigned upload) that also records calls, so tests assert publish/delete are never called.
- v0 watershed IDs go only to the test KUKAN, never production.
