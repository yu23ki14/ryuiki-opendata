/**
 * Routes: `/connect` (GET page, POST form) and `/api/sync` (a manual sync run;
 * the Cron Trigger calls `runSync` from `scheduled()` in `src/worker.ts`).
 */

import { timingSafeEqual } from "node:crypto";
import { errorText, viemChain } from "./chain";
import {
  ConfigError,
  connectConfig,
  cronSecret,
  type Env,
  type SyncConfig,
  syncConfig,
} from "./config";
import { connect, connectPage } from "./connect";
import { IdentityClient } from "./identity";
import { type Fetch, KukanClient } from "./kukan";
import { type SyncDeps, type SyncResult, sync } from "./sync";

export type Overrides = {
  fetch?: Fetch;
  /** Replace the chain built from the config (tests). */
  chain?: SyncDeps["chain"];
};

/**
 * Stop starting new datasets after this long, so one run never runs into the
 * next (the default schedule is every 15 min) and a manual request answers
 * while its client still waits.
 */
export const SYNC_BUDGET_MS = 40_000;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });

function authorized(request: Request, secret: string): boolean {
  const got = Buffer.from(request.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** One sync run with the given settings (shared by `/api/sync` and `scheduled()`). */
export async function runSync(
  config: SyncConfig,
  o: Overrides = {},
): Promise<SyncResult> {
  const result = await sync({
    kukan: new KukanClient(config.kukan.apiUrl, config.kukan.token, o.fetch),
    identity: new IdentityClient(
      config.identity.url,
      config.identity.lookupSecret,
      o.fetch,
    ),
    chain: o.chain ?? viemChain(config.chain),
    config,
    budgetMs: SYNC_BUDGET_MS,
  });
  if (result.truncated)
    console.warn(
      `sync: time budget ran out after ${result.outcomes.length} datasets`,
    );
  return result;
}

export async function handle(
  request: Request,
  env: Env,
  o: Overrides = {},
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const method = request.method;
  try {
    if (pathname === "/" && method === "GET")
      return new Response(null, {
        status: 302,
        headers: { location: "/connect" },
      });
    if (pathname === "/connect") {
      if (method === "GET") return connectPage();
      if (method === "POST")
        return await connect(request, connectConfig(env), o.fetch);
      return json(405, { error: "method_not_allowed" });
    }
    if (pathname === "/api/sync") {
      if (method !== "GET") return json(405, { error: "method_not_allowed" });
      const config = syncConfig(env);
      if (!authorized(request, cronSecret(env)))
        return json(401, { error: "unauthorized" });
      const result = await runSync(config, o);
      const errors = result.outcomes.filter((x) => x.status === "error").length;
      return json(errors ? 500 : 200, result);
    }
    return json(404, { error: "not_found" });
  } catch (e) {
    // Config errors name the missing variable, never its value.
    if (e instanceof ConfigError)
      return json(503, { error: "not_configured", detail: e.message });
    console.error(errorText(e));
    return json(500, { error: "internal_error" });
  }
}
