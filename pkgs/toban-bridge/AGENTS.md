# pkgs/toban-bridge

The bridge between KUKAN and [Toban](https://github.com/hackdays-io/toban) from the design in #45: Toban-specific work stays out of KUKAN. Two jobs:

- **P0 (#55)** `/connect`: links a KUKAN user to a Toban wallet. The user pastes their KUKAN API token; the bridge checks it with `GET /api/v1/users/me`, signs a short verifier token (ES256 JWT) and sends them to Toban's `/connect/kukan#token=<jwt>`, where they sign the `IdentityBinding` and `@toban/identity` stores it.
- **P1 (#56)** the sync (a Cron Trigger, every 15 min by default; `SYNC_SCHEDULE` changes it at deploy time; `GET /api/sync` runs it by hand): reads KUKAN's activity of the last `LOOKBACK_HOURS`; for each publication (`package.published`, or `package.created` already `active` — ADR-075) whose creator (`creatorUserId`, read from the dataset) has a wallet, mints the contributor hat, sends one THX per dataset (when configured), and credits the wallet in the dataset's extras.

Decided 2026-12-13 (#45 comment): webhooks are not used (the bridge polls KUKAN's activity API), the JWT is signed here (KUKAN unchanged), the credit is only an extras key for now. Downloads and limited sharing come later.

## Stack

Node 24 + TypeScript (strict), one Cloudflare Worker (`cloudflare.config.ts`, deployed with the `cf` CLI, which delegates the build to Wrangler; `nodejs_compat` for `node:crypto` and `Buffer`). `src/worker.ts` is the entry: `fetch` → `handle()` in `src/http.ts`, `scheduled` → the sync directly (no HTTP, no `CRON_SECRET`). `viem` for the chain, `jose` for the JWT. Tests: Vitest with in-memory fakes (`test/fakes.ts`: KUKAN with its full-replacement PUT, identity, chain); `test/worker.test.ts` covers the Worker entry, the schedule and `cloudflare.config.ts` offline.

## Commands (from the repo root)

```
pnpm toban-bridge dev          # cf dev → http://localhost:5177/connect (reads pkgs/toban-bridge/.dev.vars)
pnpm toban-bridge test
pnpm toban-bridge verify       # typecheck + test (offline, no Cloudflare login)
pnpm toban-bridge run deploy:dry # bundle and list the bindings, upload nothing
pnpm toban-bridge run deploy       # → ryuiki-toban-bridge (needs the Cloudflare login, below)
```

Settings are in `.dev.vars.example` (copy to `.dev.vars`); a missing one is a 503 naming it, and the Cron Trigger logs `{"sync":"not_configured","detail":"<VAR> is not set"}` instead of throwing. `curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:5177/api/sync` runs one sync by hand; `curl "http://localhost:5177/cdn-cgi/local/scheduled?cron=*/15+*+*+*+*"` runs `scheduled()` locally.

## Deploy

- **CI**: merging to `main` deploys this Worker when its code changes (`.github/workflows/deploy.yml`; root `AGENTS.md` > Deploy). It passes the `production` environment's `SYNC_SCHEDULE` variable (unset = the default), so set that variable rather than relying on a manual deploy's shell.
- Worker `ryuiki-toban-bridge` on the ryuiki Cloudflare account (`cf` auth profile `ryuiki-od`: `cf auth activate ryuiki-od <checkout>` once, or `--profile ryuiki-od`; the same account runs Toban's own Workers, do not touch them). Served at `https://toban-bridge.ryuiki.org` (a Workers Custom Domain from `domains` in `cloudflare.config.ts`; the deploy creates its DNS record and certificate) and at its `workers.dev` URL (`workersDev: true`).
- Plain vars (in `cloudflare.config.ts`): `KUKAN_API_URL` and `KUKAN_SITE_URL` = `https://catalog.ryuiki.org`, `TOBAN_APP_URL` = `https://toban.xyz`, `TOBAN_IDENTITY_URL` = `https://toban-identity-base.kawabeyuki23.workers.dev`. The bridge talks to Toban on **Base** (decided 2026-12-13). Toban is generalizing its Discord `/connect` page to every provider; until `/connect/kukan` exists the redirect lands on a missing page.
- Secrets on the Worker: `VERIFIER_PRIVATE_KEY` — the Base key pair in Keeper (Toban folder, "toban-bridge KUKAN verifier key (base)"), whose public key is the Base identity's `KUKAN_VERIFIER_PUBLIC_KEY`; `TOBAN_LOOKUP_SECRET` — Keeper "CF lookup read secret", the Base identity's `LOOKUP_READ_SECRET`. Replace both from Keeper, never generate new ones without changing Toban's side too.
- Secrets (`cf workers secrets update <NAME> --worker ryuiki-toban-bridge --type secret_text < file` — the value is read from stdin, so it stays out of shell history; secrets are kept across deploys): `VERIFIER_PRIVATE_KEY` and `TOBAN_LOOKUP_SECRET` are set from Keeper (above). Everything else for the sync (`KUKAN_API_TOKEN`, `CHAIN_ID`, `RPC_URL`, `HATS_*`, `CONTRIBUTOR_HAT_ID`, `BRIDGE_PRIVATE_KEY`, `THX_*`, `CRON_SECRET`) is unset until #45 decides it, so the cron only logs `not_configured`.
- `SYNC_SCHEDULE` (5-field UTC cron, default `*/15 * * * *`) is read by `cloudflare.config.ts` from the shell that runs the deploy: `SYNC_SCHEDULE="0 * * * *" pnpm toban-bridge run deploy`. Every later deploy must pass it again, or it falls back to the default (the deploy output prints the `schedule:` it applied — check it). Keep `LOOKBACK_HOURS` well above its interval. The account is on Workers Paid (since 2026-12-13): 30 s CPU per invocation. `POST /connect` uses 1–5 ms; check the cron's CPU time in Workers Logs once the sync is configured (it signs transactions with secp256k1 in JS).
- Logs: Workers Logs is on (`observability`); `cf observability tail --worker ryuiki-toban-bridge` streams them.

## Interfaces it depends on (built in other repos)

Written in #55/#56; KUKAN's side is ADR-075 in yu23ki14/kukan#2 (branch `feat/package-activity-feed`; the PR description has the details. KUKAN changes go to the yu23ki14/kukan fork, not kukan-project). Change them there first.

- **KUKAN** ADR-075 (`docs/adr/en/075-dataset-activity-feed.md` in KUKAN): `GET /api/v1/activity?since=<ISO>&limit=100`, then `?cursor=<previous cursor>` while `hasMore` (`since` and `cursor` together are a 400; there is no type filter) → `{ items: [{ id, type, timestamp, user, package: { id, name, title, state, private }, organization: { id, name, title } }], cursor, hasMore }`, oldest first, only what the caller may view (`canViewPackage`). `package` is the dataset as the change left it (`organization` comes from its `ownerOrg`); `user` is null for anonymous readers (the bridge does not use it). Rows younger than 5 s are held back (the next run reads them); restores are not recorded, so a dataset restored after its publication left the `LOOKBACK_HOURS` window is not counted. `GET /api/v1/packages/:id` is 404 for drafts and deleted datasets.
- **Toban identity** `kukan` provider: verifies our JWT (`iss` = `VERIFIER_ISSUER`, default `kukan-toban-bridge` on both sides, `provider: "kukan"`, `accountId` = KUKAN user id, `exp` = 10 min) with the public key in `KUKAN_VERIFIER_PUBLIC_KEY`; frontend route `/connect/kukan#token=`; lookup `GET /api/lookup?provider=kukan&account_id=` with `x-toban-lookup-secret` → `{ wallet }` / 404.
- **Toban contracts** (unchanged): `Hats.isWearerOfHat`, `HatsTimeFrameModule.mintHat(hatId, wearer, 0)` — the bridge's wallet needs the workspace's `minterHat`; `ThanksToken.mintFrom(from, to, value, relatedRoles, data)` — `THX_FROM` must `approveMint` the bridge's wallet, and `data` is the dataset URL in UTF-8.

## Invariants

- Undecided in #45: the chain/workspace (`CHAIN_ID`, contract addresses, `CONTRIBUTOR_HAT_ID`) and whose allowance pays the THX (`THX_*`). Read them only in `src/config.ts`; never hard-code one. No `THX_FROM` → no THX, the role and credit still happen.
- Count only publications, filtered here (the feed has every type): public, in `KUKAN_OWNER_ORG` (id or name), re-checked against the dataset as it is now. Drafts and updates never count.
- A dataset already credited, with `toban_role` (`<chainId>:<hatId>`, written only once the hat is worn) and `toban_thanks` (when THX is on), is skipped before any identity or chain call, so a week of old events stays cheap and a failed hat is retried.
- Publication is judged from the event (ADR-075 hides what happened while a dataset was private): a dataset published private and made public later is not counted. Intended for now; revisit with limited sharing (P2).
- Never send twice. The hat: `isWearerOfHat` first. The THX: simulate first (a revert writes nothing), then claim `extras.toban_thanks` with `pending:<time>:<nonce>` and read it back, send, set `<chainId>:<txHash>`; any value means "already". Only a failed simulation (`NotSentError`) removes the claim; anything after the send leaves `pending` for a human to check on-chain. KUKAN's PUT has no compare-and-set, so runs must not overlap (one Cron Trigger; no manual run while it is on).
- A failed hat does not hold back the THX or the credit; the outcome is `error` with both reasons. Error texts use viem's `shortMessage` (the full message holds the RPC URL, often with a key).
- `THX_AMOUNT` is in whole THX (18 decimals).
- KUKAN's PUT on a published dataset replaces it whole: `KukanClient.updateExtras` re-reads and sends every field back (`fullBody`). If KUKAN adds a package field, add it to `fullBody` or the bridge will clear it.
- The user's KUKAN token is used for one `/users/me` call: never stored, logged, or put in a response (tested). Workers Logs record the URL, status and headers (Cloudflare masks `authorization` as `********`, checked 2026-12-13), never the body.
- `BRIDGE_PRIVATE_KEY` is for test networks. Before mainnet, move signing to Turnkey with a policy limited to `mintHat`/`mintFrom` (#45) — not done yet.
- Deploying, creating the Toban workspace and granting hats are human decisions.
