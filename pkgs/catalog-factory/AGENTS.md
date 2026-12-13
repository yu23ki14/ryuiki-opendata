# pkgs/catalog-factory

The KUKAN registration factory (plan: `docs/catalog-factory-plan.md`, issues #31–#33): a remote MCP server (Streamable HTTP) that is the factory's only entry point. Agents do the data work in their own environment; this server hands out the rules (the guide), the authoritative watershed polygon, and (#33) writes private KUKAN drafts with the caller's own KUKAN token. No LLM calls inside tools, no data processing, no publish/delete.

## Stack

Node 24 + TypeScript (strict), Vercel Functions via the Build Output API (esbuild bundle, same as `pkgs/watershed-api`) in production; a Cloudflare Workers build of the same code (`cloudflare.config.ts`, `src/worker.ts`) is kept alongside but does not serve production (see Deploy). `@modelcontextprotocol/sdk` + `zod`, `hyparquet` + `hyparquet-compressors` (ZSTD) read the released GeoParquet by HTTP Range. Watershed attributes, ID rules and the Node adapter come from `@ryuiki/watershed-api` (workspace dependency: a change there re-runs this package's verify). Tests: Vitest.

## Commands (from the repo root)

```
pnpm catalog-factory dev        # http://localhost:5176/mcp, /mcp/<token>, /geometry/<id>.geojson
pnpm catalog-factory typecheck
pnpm catalog-factory test       # Vitest, no network (test/fixtures/watersheds-sample.parquet)
pnpm catalog-factory build      # .vercel/output/: functions/api/factory.func, static/, config.json
pnpm catalog-factory verify     # typecheck + test + build + scripts/check-build.mjs (runs the built function behind config.json's routes) + cf build + scripts/check-worker.mjs (runs the Worker bundle in local workerd, no network)
pnpm catalog-factory dev:worker # the Worker in local workerd: http://localhost:5178
pnpm catalog-factory deploy:worker:dry   # bundle size, no login
pnpm catalog-factory deploy:worker       # cf deploy (see Deploy > Cloudflare Workers)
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
- `src/factory.ts` — `Factory`: `geometryInfo` (tool body: `geojson_url`, the parquet URL, `clip_geometry`, `clip_credit`), `geometryFeature` (the GeoJSON). `src/http.ts` routes; `src/setup.ts` wires the release and reads the settings from an env object (runs in Node and workerd); `src/load.ts` adds the Node defaults (local parquet files, process.env); `src/vercel/functions.ts` is the Vercel bundle entry, `src/worker.ts` the Worker entry (it must not import `src/load.ts`: hyparquet's workerd build has no `asyncBufferFromFile`).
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

### Vercel (production)

Production: `https://od-factory.ryuiki.org` (custom domain on the Vercel project). Links and plugin manifests use this domain, never `*.vercel.app`.

A separate Vercel project: Root Directory `pkgs/catalog-factory`, "Include files outside the root directory" on (the bundle inlines `../../data/watersheds/japan`), Framework Other, Node 24; `vercel.json` runs `pnpm build` and Vercel deploys `.vercel/output/` as-is. Tokens come with each request; set `KUKAN_URL` (and `KUKAN_ORG` if not `ryuiki-opendata`) to the test KUKAN (`https://catalog.ryuiki.org`), which must be reachable from Vercel; no secret is needed. The presigned upload URLs KUKAN returns must be reachable by agents (they PUT to them directly). Never point it at the production KUKAN while IDs are v0.

After the first deploy, in the project's Firewall add a **Rate limit** custom rule: If Request Path starts with `/mcp` or `/geometry`, Fixed window 60 s, 120 requests, keyed by IP, action Too Many Requests (429). Vercel's request logs may keep the `/mcp/<token>` path: that is why tokens must expire. Deploying publishes the v0 IDs and the factory: a human decides that.

### Cloudflare Workers (Workers Paid; domain switch pending)

Worker `ryuiki-catalog-factory` on the ryuiki Cloudflare account (`cf` auth profile `ryuiki-od`; the account also runs Toban's Workers and `ryuiki-toban-bridge`, do not touch them). The account is on **Workers Paid** (2026-12-13); `limits.cpuMs` is 30 s CPU (the Paid default, chosen to match Vercel's 30 s wall-clock `maxDuration`; workerd has no wall-clock cap for HTTP requests, and `tag_watersheds` starts no level after its 15 s wall-clock budget). `cloudflare.config.ts` has `domains: ["od-factory.ryuiki.org"]` and `workersDev: false` (one public entry, behind the zone's rate limit). Plain vars in `cloudflare.config.ts` (`KUKAN_URL` = the test KUKAN); no secret. The attribute CSVs and `public/index.html` are inlined (`with { type: "text" }`; ~830 KiB gzip), and the CSV index is built in the global scope (Worker startup ~200 ms), not per request.

**State on 2026-12-13: the switch is not done.** The deploy uploaded the Worker but could not attach the domain, because `od-factory.ryuiki.org` still has the Vercel CNAME (`9832b97c121351ef.vercel-dns-016.com`, DNS only, TTL auto), and the agent was not permitted to delete it. To switch (all `cf` commands with `--profile ryuiki-od`):

0. Check the path not yet run in workerd (below): deploy a throwaway copy (another `name`, `workersDev: true`, no `domains`), run a real write with a contributor's token — `tag_watersheds` (point and clip) and `validate_draft` against the test KUKAN — then delete the copy.
1. Find the CNAME's id (`cf dns records list --zone ryuiki.org --name od-factory.ryuiki.org`) and delete it (`cf dns records delete <id> --zone ryuiki.org`).
2. `pnpm catalog-factory deploy:worker` (creates the record and certificate), and check `https://od-factory.ryuiki.org` answers with `cf-ray` and no `x-vercel-id`.

**Rollback**: delete the Worker's custom domain (dashboard → Worker → Domains & Routes, or the Workers domains API), then recreate the CNAME `od-factory` → `9832b97c121351ef.vercel-dns-016.com`, proxied off; the Vercel project still holds the domain. To stay on Vercel for good, also remove `domains` from `cloudflare.config.ts` and its assertion in `test/worker.test.ts`, or the next deploy re-attaches it.

**Rate limit**: the zone's `http_ratelimit` rule "catalog-factory: per-IP rate limit…" blocks with 429 for 10 s (mitigation timeout) when an IP (per colo) sends more than 20 requests in 10 s to `od-factory.ryuiki.org` `/mcp*` or `/geometry*`. The zone is on the Free plan, which allows one rule with a 10 s period only, so it is the same average as Vercel's 120 / 60 s but not the same window. It only applies once the hostname is served through Cloudflare (the Worker).

It answers the same as production for every token-less request (checked 2026-12-13, status and body identical: `initialize`, `tools/list`, `read_guide`, `get_watershed_geometry`, write tools without a token, `GET /mcp`, `/geometry/<id>.geojson` for 010001, 830307 and 830303, a 404, `/`). It could not run on Workers Free (10 ms CPU per request), hence Paid. Measured CPU per request (5 runs each, 2026-12-13):

| Request                                                                                             | CPU ms                                       |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| MCP `initialize`, `tools/list`, `read_guide`, `get_watershed_geometry`, write tools without a token | 1–10 (first request after deploy 20)         |
| `GET /geometry/010001.geojson` (11 km², 21 KB)                                                      | 23–79                                        |
| `GET /geometry/830307.geojson` (相模川, 300 KB)                                                     | 158–177                                      |
| `GET /geometry/830303.geojson` (利根川, 1.1 MB)                                                     | 732–968                                      |
| `tag_watersheds`                                                                                    | not measured (needs a token); ~1 s on Vercel |

Parquet decoding (ZSTD + WKB) and GeoJSON output dominate. `scripts/check-worker.mjs` runs the parquet path in workerd but not the PMTiles path (`tag_watersheds`, clip checks through watershed-api's `FetchSource`): check that with a real write before the Worker serves production.

`workers.dev` is off: a zone rate limiting rule cannot cover it.

**Logs**: observability is off (`cloudflare.config.ts`, asserted by `test/worker.test.ts`). Workers Logs' invocation logs, traces and Issues record the full request URL — `/mcp/<token>` included; only query strings can be redacted — so do not turn them on, add Logpush or a Tail Worker, and do not stream real-time logs (`cf observability tail`, `wrangler tail`, the dashboard's live logs: they show full URLs whatever the setting). To measure CPU, deploy a copy under a throwaway Worker name with observability on (on this Worker, any `/mcp/<token>` request sent meanwhile would be recorded), send only token-less requests, read `$workers.cpuTimeMs` (`cf o11y telemetry query --view events`, filter `$metadata.service`), then delete the copy.

## Invariants

- Never log request URLs or paths (`/mcp/<token>` is a credential), never put the token in a tool result, never store the token.
- Polygons are never simplified here; the tool returns where to GET them, not the polygon (models should not carry geometry).
- The guide says what a draft must satisfy, never how to make it (no per-source recipes).
- Tests never touch the network or KUKAN: `test/fakeKukan.ts` is an in-memory KUKAN (draft access, creatorUserId, extras replaced on PUT, presigned upload) that also records calls, so tests assert publish/delete are never called.
- v0 watershed IDs go only to the test KUKAN, never production.
