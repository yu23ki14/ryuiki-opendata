# agent-plugins

Plugins we hand out so anyone's agent can read the catalog and use the factory with the same setup (issue #38). One directory per plugin; each is both an [Agent Plugins](https://agent-plugins.org/) 1.0.0 plugin and a Claude Code plugin. The repository root's `.claude-plugin/marketplace.json` lists them for Claude Code (`/plugin marketplace add yu23ki14/ryuiki-opendata`).

This directory is the workspace package `@ryuiki/agent-plugins` only so that `verify.sh` checks the plugins; the plugin directories themselves hold no package files.

## Commands (from the repo root)

```
pnpm agent-plugins test         # schemas, manifests in step, no secrets, skills name real tools, marketplace
pnpm agent-plugins verify       # typecheck + test
claude plugin validate ./agent-plugins/ryuiki-data-factory --strict   # Claude Code's own check (not in CI: the CLI is not there); same for ryuiki-data-catalog
claude plugin validate . --strict                              # the marketplace
```

## Layout

- Plugin names are kebab-case (both specs require it): `ryuiki-data-catalog` is RyuikiDataCatalog, `ryuiki-data-factory` is RyuikiDataFactory (was `datafactory` up to 0.2.2).
- `ryuiki-data-catalog/` — read only, no token: MCP `ryuiki-watershed` and `kukan` (the test KUKAN's own read-only MCP at `https://catalog.ryuiki.org/api/mcp`, not built here), skill `watershed-data-search`. KUKAN's MCP cannot filter by watershed, so the skill points to the REST `extras_watershed_ids` filter. Its tool names are listed in the test's `EXTERNAL_TOOLS`; refresh them from `tools/list` when KUKAN's MCP version moves.
- `ryuiki-data-factory/` — MCP `ryuiki-watershed` (`pkgs/watershed-api`) and `ryuiki-factory` (`pkgs/catalog-factory`), skill `kukan-registration`.
  - `plugin.json`, `mcp.json` — Agent Plugins. `mcp.json` uses `streamable-http`, and carries **no auth header** (the spec forbids secrets and has no variable expansion).
  - `.claude-plugin/plugin.json` — Claude Code. Repeats name/version/description/URLs (a test keeps them equal) and declares the servers inline with `type: "http"`; the factory gets `Authorization: Bearer ${user_config.kukan_token}` from a `sensitive` `userConfig`. Left empty, the header arrives as `Bearer` or unexpanded, and the factory reads both as "no token" (`pkgs/catalog-factory/src/token.ts`).
  - `skills/<name>/SKILL.md` — steps only. The registration rules live in `pkgs/catalog-factory/src/guide.ts` (served by `read_guide`); never copy them here. Every backticked `snake_case` tool name in a skill must exist in a server's `registerTool` (test).
  - `README.md` — install, the token, and per-client config (Codex, Cursor, Claude Chat) for other URLs.
  - `GETTING-STARTED.md` — Claude app (desktop/web) walkthrough: install, connect with `Authorization: Bearer <token>`, draft one dataset, publish it in KUKAN. No URLs here (the README's URL table is the one place for URLs).
- `schemas/agent-plugins-1.0.0/` — the spec's JSON Schemas, vendored so tests need no network. Apache-2.0, from <https://github.com/agentplugins/agent-plugins-spec> (`schemas/1.0.0/`). Move to a newer version only once it is published at agent-plugins.org.
- `test/plugins.test.ts` — covers every directory here that has a `plugin.json`. A new server needs its source added to `SERVER_SOURCES` (or, if it is not in this repo, its tools to `EXTERNAL_TOOLS`).

## Invariants

- No credential in any plugin file. Tokens are set per user in the client (Claude Code `userConfig`, or the client's own MCP config).
- URLs are fixed in the plugin. Other deploys or localhost go in the user's own client config (README).
- Bump `version` in both manifests when a plugin changes, so clients see an update.
- The URLs are the custom domains of the deploys: `resolver.ryuiki.org` (`pkgs/watershed-api`, Cloudflare Workers) and `od-factory.ryuiki.org` (`pkgs/catalog-factory`); the map is `map.ryuiki.org` (`pkgs/map-preview`). `catalog.ryuiki.org` is the test KUKAN; its read-only MCP is at `/api/mcp` (not `/mcp`). Never use the `*.vercel.app` names. Moving a deploy means changing both manifests, the README and any skill that names the URL together (a test keeps skill URLs on the manifests' hosts) and bumping `version`. Deciding who gets the plugin is a human call (v0 IDs).
