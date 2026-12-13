# pkgs/toban-bridge

The bridge between KUKAN and [Toban](https://github.com/hackdays-io/toban) from the design in #45: Toban-specific work stays out of KUKAN. Two jobs:

- **P0 (#55)** `/connect`: links a KUKAN user to a Toban wallet. The user pastes their KUKAN API token; the bridge checks it with `GET /api/v1/users/me`, signs a short verifier token (ES256 JWT) and sends them to Toban's `/connect/kukan#token=<jwt>`, where they sign the `IdentityBinding` and `@toban/identity` stores it.
- **P1 (#56)** the sync (a Cron Trigger, every 15 min by default; `SYNC_SCHEDULE` changes it at deploy time; `GET /api/sync` runs it by hand): reads KUKAN's activity of the last `LOOKBACK_HOURS`; for each publication (`package.published`, or `package.created` already `active` — ADR-075) whose creator (`creatorUserId`, read from the dataset) has a wallet, mints the contributor hat, sends one THX per dataset (when configured), and credits the wallet in the dataset's extras.

Decided 2026-12-13 (#45 comment): webhooks are not used (the bridge polls KUKAN's activity API), the JWT is signed here (KUKAN unchanged), the credit is only an extras key for now. Downloads and limited sharing come later.

## Stack

Node 24 + TypeScript (strict), one Cloudflare Worker (`cloudflare.config.ts`, deployed with the `cf` CLI, which delegates the build to Wrangler; `nodejs_compat` for `node:crypto` and `Buffer`). `src/worker.ts` is the entry: `fetch` → `handle()` in `src/http.ts`, `scheduled` → the sync directly (no HTTP, no `CRON_SECRET`). `viem` for the chain (writes signed by Turnkey: `src/signer/turnkey.ts`, below), `jose` for the JWT. Tests: Vitest with in-memory fakes (`test/fakes.ts`: KUKAN with its full-replacement PUT, identity, chain); `test/worker.test.ts` covers the Worker entry, the schedule and `cloudflare.config.ts` offline.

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

- Worker `ryuiki-toban-bridge` on the ryuiki Cloudflare account (`cf` auth profile `ryuiki-od`: `cf auth activate ryuiki-od <checkout>` once, or `--profile ryuiki-od`; the same account runs Toban's own Workers, do not touch them). Served at `https://toban-bridge.ryuiki.org` (a Workers Custom Domain from `domains` in `cloudflare.config.ts`; the deploy creates its DNS record and certificate) and at its `workers.dev` URL (`workersDev: true`).
- Plain vars (in `cloudflare.config.ts`): `KUKAN_API_URL` and `KUKAN_SITE_URL` = `https://catalog.ryuiki.org`, `TOBAN_APP_URL` = `https://toban.xyz`, `TOBAN_IDENTITY_URL` = `https://toban-identity-base.kawabeyuki23.workers.dev`, and the Turnkey identifiers `TURNKEY_API_BASE_URL`, `TURNKEY_ORGANIZATION_ID`, `TURNKEY_SIGNER_ADDRESS` (below). The bridge talks to Toban on **Base** (decided 2026-12-13). Toban is generalizing its Discord `/connect` page to every provider; until `/connect/kukan` exists the redirect lands on a missing page.
- Secrets on the Worker: `VERIFIER_PRIVATE_KEY` — the Base key pair in Keeper (Toban folder, "toban-bridge KUKAN verifier key (base)"), whose public key is the Base identity's `KUKAN_VERIFIER_PUBLIC_KEY`; `TOBAN_LOOKUP_SECRET` — Keeper "CF lookup read secret", the Base identity's `LOOKUP_READ_SECRET`. Replace both from Keeper, never generate new ones without changing Toban's side too. `TURNKEY_API_PUBLIC_KEY` / `TURNKEY_API_PRIVATE_KEY` — the Turnkey API key (Keeper, below); set 2026-12-13.
- Secrets (`cf workers secrets update <NAME> --worker ryuiki-toban-bridge --type secret_text < file` — the value is read from stdin, so it stays out of shell history; secrets are kept across deploys): `VERIFIER_PRIVATE_KEY`, `TOBAN_LOOKUP_SECRET` and `TURNKEY_API_*` are set (above). Everything else for the sync (`KUKAN_API_TOKEN`, `CHAIN_ID`, `RPC_URL`, `HATS_*`, `CONTRIBUTOR_HAT_ID`, `THX_*`, `CRON_SECRET`) is unset until #45 decides it, so the cron only logs `not_configured`.
- `SYNC_SCHEDULE` (5-field UTC cron, default `*/15 * * * *`) is read by `cloudflare.config.ts` from the shell that runs the deploy: `SYNC_SCHEDULE="0 * * * *" pnpm toban-bridge run deploy`. Every later deploy must pass it again, or it falls back to the default (the deploy output prints the `schedule:` it applied — check it). Keep `LOOKBACK_HOURS` well above its interval. The account is on Workers Paid (since 2026-12-13): 30 s CPU per invocation. `POST /connect` uses 1–5 ms; check the cron's CPU time in Workers Logs once the sync is configured (Turnkey signs; the Worker only stamps each request with P-256 in WebCrypto).
- Logs: Workers Logs is on (`observability`); `cf observability tail --worker ryuiki-toban-bridge` streams them.

## Turnkey (#65)

Writes (`mintHat`, `mintFrom`) are simulated on `RPC_URL`, signed by Turnkey, and broadcast to `RPC_URL`; reads never touch Turnkey. The same setup as Toban's Discord bot (`pkgs/extensions/discord-bot/docs/turnkey-setup.md` in hackdays-io/toban).

- **Signer**: `src/signer/turnkey.ts` is ported from Toban's `src/signer/turnkey.ts` (MIT, attribution in the file) instead of Turnkey's `@turnkey/viem`: no new dependency, the same code already signs on Base from a Worker, and its `fetch` can be replaced, so `test/turnkey.test.ts` runs against an offline fake Turnkey and node. It stamps the request body (`X-Stamp`, P-256 via WebCrypto) and uses **only** `ACTIVITY_TYPE_SIGN_TRANSACTION_V2`; `signMessage`/`signTypedData` throw without calling Turnkey. Anything but a completed signature (a policy denial is `403 No policies evaluated to outcome: Allow`) is a `TurnkeyError`, which `src/chain.ts` turns into `NotSentError` — nothing was broadcast, so the sync drops its THX claim and retries next run.
- **Resources** (created 2026-12-13, #65): organization "Toban" `24cfae8c-aae0-4341-8492-295057f66bac` (shared with Toban's bot); wallet `ryuiki-toban-bridge` (id `a82a34f3-0d52-50df-82da-abbbf0b607b8`), address `0x0d7664bcCCb4637a96cBC819853e556ffFAFdC9c` (`m/44'/60'/0'/0/0`; needs Base ETH for gas — none yet); user `ryuiki toban-bridge` (non-root, id `65e0d85d-2fe1-46bd-93c7-d46513a3d37e`, not in the root quorum) with API key `ryuiki-toban-bridge`; policy `ryuiki-toban-bridge-base` (id `bf52690b-9ab2-4e44-8944-4c1e74ceb6b8`).
- **Settings**: vars `TURNKEY_API_BASE_URL` (default `https://api.turnkey.com`), `TURNKEY_ORGANIZATION_ID`, `TURNKEY_SIGNER_ADDRESS` in `cloudflare.config.ts`; secrets `TURNKEY_API_PUBLIC_KEY` (66 hex, compressed) and `TURNKEY_API_PRIVATE_KEY` (64 hex; a trailing `:p256` from the CLI is stripped). The key pair is in Keeper (Toban folder, "Turnkey API key: ryuiki-toban-bridge (ryuiki toban-bridge)").
- **Policy**: `turnkey/policy.json` is the source of truth (with its `policyId`). It allows the user to sign from the wallet on Base (8453), value 0, only `mintHat` (`0x6a0ff8a1`) and `safeTransferFrom` (`0xf242432a`, the role shares of #66). Change it in a PR; after merge a human runs `./turnkey/apply-policy.sh base` (dry run: looks the policy up, prints the request) and then `--apply`, with the root user's key in `TK_ADMIN_KEY`. The script updates by `policyId` (create and update spell the fields differently). Agents never apply it. Once the workspace's contracts are fixed, pin `eth.tx.to`.
- **THX is refused until #66.** `ThanksToken.mintFrom` (`0x40062e89`) is not in the policy, so with `THX_FROM` set every THX is a 403 → `NotSentError` → the claim is removed and the outcome is `error`, retried each run. Leave `THX_FROM` unset until #66 replaces the THX with share transfers; `test/policy.test.ts` keeps this documented.
- **Rotating the API key** (leak, or someone with access leaves): as the root user, `turnkey generate api-key --organization <org> --key-name ryuiki-toban-bridge-<date>`, add the `.public` to the user `ryuiki toban-bridge` (never to a root user — root bypasses the policy), store both in Keeper, set the two secrets from the files (`cut -d: -f1 <name>.private | cf workers secrets update TURNKEY_API_PRIVATE_KEY ...`), check a sync, then delete the old API key from the user and the local files. The policy names the user, not the key, so it does not change.
- **Never export the wallet** (`turnkey wallets export`): the key stays in the enclave. A new signer means a new wallet account, a new `TURNKEY_SIGNER_ADDRESS` (a var, so a PR and a deploy), gas on it, the `minterHat`/allowances moved to it, and `wallet.id` in the policy.

## Interfaces it depends on (built in other repos)

Written in #55/#56; KUKAN's side is ADR-075 in yu23ki14/kukan#2 (branch `feat/package-activity-feed`; the PR description has the details. KUKAN changes go to the yu23ki14/kukan fork, not kukan-project). Change them there first.

- **KUKAN** ADR-075 (`docs/adr/en/075-dataset-activity-feed.md` in KUKAN): `GET /api/v1/activity?since=<ISO>&limit=100`, then `?cursor=<previous cursor>` while `hasMore` (`since` and `cursor` together are a 400; there is no type filter) → `{ items: [{ id, type, timestamp, user, package: { id, name, title, state, private }, organization: { id, name, title } }], cursor, hasMore }`, oldest first, only what the caller may view (`canViewPackage`). `package` is the dataset as the change left it (`organization` comes from its `ownerOrg`); `user` is null for anonymous readers (the bridge does not use it). Rows younger than 5 s are held back (the next run reads them); restores are not recorded, so a dataset restored after its publication left the `LOOKBACK_HOURS` window is not counted. `GET /api/v1/packages/:id` is 404 for drafts and deleted datasets.
- **Toban identity** `kukan` provider: verifies our JWT (`iss` = `VERIFIER_ISSUER`, default `kukan-toban-bridge` on both sides, `provider: "kukan"`, `accountId` = KUKAN user id, `exp` = 10 min) with the public key in `KUKAN_VERIFIER_PUBLIC_KEY`; frontend route `/connect/kukan#token=`; lookup `GET /api/lookup?provider=kukan&account_id=` with `x-toban-lookup-secret` → `{ wallet }` / 404.
- **Toban contracts** (unchanged): `Hats.isWearerOfHat`, `HatsTimeFrameModule.mintHat(hatId, wearer, 0)` — the bridge's wallet (`TURNKEY_SIGNER_ADDRESS`) needs the workspace's `minterHat`; `ThanksToken.mintFrom(from, to, value, relatedRoles, data)` — `THX_FROM` must `approveMint` the bridge's wallet, and `data` is the dataset URL in UTF-8.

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
- The bridge never holds an Ethereum key: every write is signed by Turnkey (below). Never add a raw-key fallback.
- Deploying, creating the Toban workspace and granting hats are human decisions.
