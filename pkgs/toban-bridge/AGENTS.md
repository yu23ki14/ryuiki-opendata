# pkgs/toban-bridge

The bridge between KUKAN and [Toban](https://github.com/hackdays-io/toban) from the design in #45: Toban-specific work stays out of KUKAN. Two jobs:

- **P0 (#55)** `/connect`: links a KUKAN user to a Toban wallet. The user pastes their KUKAN API token; the bridge checks it with `GET /api/v1/users/me`, signs a short verifier token (ES256 JWT) and sends them to Toban's `/connect/kukan#token=<jwt>`, where they sign the `IdentityBinding` and `@toban/identity` stores it.
- **P1 (#56)** `/api/sync` (Vercel Cron, every 15 min): reads KUKAN's `package.published` activity of the last `LOOKBACK_HOURS`; for each dataset whose creator (`creatorUserId`) has a wallet, mints the contributor hat, sends one THX per dataset (when configured), and credits the wallet in the dataset's extras.

Decided 2026-12-13 (#45 comment): webhooks are not used (the bridge polls KUKAN's activity API), the JWT is signed here (KUKAN unchanged), the credit is only an extras key for now. Downloads and limited sharing come later.

## Stack

Node 24 + TypeScript (strict), Vercel Functions via the Build Output API (one esbuild bundle, like `pkgs/catalog-factory`; `crons` in `config.json`). `viem` for the chain, `jose` for the JWT. Tests: Vitest with in-memory fakes (`test/fakes.ts`: KUKAN with its full-replacement PUT, identity, chain).

## Commands (from the repo root)

```
pnpm toban-bridge dev        # http://localhost:5177/connect (reads pkgs/toban-bridge/.env)
pnpm toban-bridge test
pnpm toban-bridge verify     # typecheck + test + build + scripts/check-build.mjs
```

`curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:5177/api/sync` runs one sync by hand. Settings are in `.env.example`; a missing one is a 503 naming it.

## Interfaces it depends on (built in other repos)

Written in #55/#56 and yu23ki14/kukan#1; change them there first.

- **KUKAN** `GET /api/v1/activity?since=&type=package.published&limit=100&cursor=` → `{ items: [{ id, createdAt, type, userId, objectType, objectId, data: { name, title, ownerOrg, private, creatorUserId } }], nextCursor }`, ascending, only what the caller may view. Not in KUKAN yet (kukan#1).
- **Toban identity** `kukan` provider: verifies our JWT (`iss` = `VERIFIER_ISSUER`, `provider: "kukan"`, `accountId` = KUKAN user id, `exp` = 10 min) with the public key in `KUKAN_VERIFIER_PUBLIC_KEY`; frontend route `/connect/kukan#token=`; lookup `GET /api/lookup?provider=kukan&account_id=` with `x-toban-lookup-secret` → `{ wallet }` / 404.
- **Toban contracts** (unchanged): `Hats.isWearerOfHat`, `HatsTimeFrameModule.mintHat(hatId, wearer, 0)` — the bridge's wallet needs the workspace's `minterHat`; `ThanksToken.mintFrom(from, to, value, relatedRoles, data)` — `THX_FROM` must `approveMint` the bridge's wallet, and `data` is the dataset URL in UTF-8.

## Invariants

- Undecided in #45: the chain/workspace (`CHAIN_ID`, contract addresses, `CONTRIBUTOR_HAT_ID`) and whose allowance pays the THX (`THX_*`). Read them only in `src/config.ts`; never hard-code one. No `THX_FROM` → no THX, the role and credit still happen.
- Count only what a human published: `package.published`, public, in `KUKAN_OWNER_ORG`, re-checked against the dataset as it is now. Drafts never count.
- Never send twice. The hat: `isWearerOfHat` first. The THX: `extras.toban_thanks` is `pending:<time>` before sending and `<chainId>:<txHash>` after; any value means "already". Only a failed simulation (`NotSentError`) clears it; anything after the send leaves `pending` for a human to check on-chain.
- KUKAN's PUT on a published dataset replaces it whole: `KukanClient.mergeExtras` re-reads and sends every field back (`fullBody`). If KUKAN adds a package field, add it to `fullBody` or the bridge will clear it.
- The user's KUKAN token is used for one `/users/me` call: never stored, logged, or put in a response (tested). The Node adapter never prints the request.
- `BRIDGE_PRIVATE_KEY` is for test networks. Before mainnet, move signing to Turnkey with a policy limited to `mintHat`/`mintFrom` (#45) — not done yet.
- Deploying, creating the Toban workspace and granting hats are human decisions.
