/**
 * Cloudflare Workers entry (`cloudflare.config.ts`): `fetch` serves the routes
 * in `src/http.ts`; `scheduled` is the Cron Trigger, which runs the sync
 * directly (no HTTP, so no CRON_SECRET).
 */

import { errorText } from "./chain";
import { ConfigError, type Env, syncConfig } from "./config";
import { handle, type Overrides, runSync } from "./http";

/** The parts of workerd's ScheduledController / ExecutionContext used here. */
type Scheduled = { cron: string; scheduledTime: number };
type Context = { waitUntil(promise: Promise<unknown>): void };

/**
 * One scheduled run. Missing settings are logged as `not_configured` (naming
 * the variable, never a value) and do not throw: the sync settings are
 * undecided (#45), and a throwing cron only fills the logs.
 */
export async function scheduledSync(env: Env, o: Overrides = {}) {
  let config: ReturnType<typeof syncConfig>;
  try {
    config = syncConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) {
      console.warn(
        JSON.stringify({ sync: "not_configured", detail: e.message }),
      );
      return undefined;
    }
    throw e;
  }
  try {
    const result = await runSync(config, o);
    const errors = result.outcomes.filter((x) => x.status === "error");
    // The bridge ran out of shares: an admin has to act, so log it loudly.
    const short = result.outcomes.filter(
      (x) => x.status === "insufficient_budget",
    );
    (errors.length || short.length ? console.error : console.log)(
      JSON.stringify({
        sync: errors.length
          ? "error"
          : short.length
            ? "insufficient_budget"
            : "ok",
        since: result.since,
        events: result.outcomes.length,
        errors: errors.map(({ packageId, error }) => ({ packageId, error })),
        insufficientBudget: short.length,
        truncated: result.truncated,
      }),
    );
    return result;
  } catch (e) {
    console.error(JSON.stringify({ sync: "failed", error: errorText(e) }));
    return undefined;
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  },
  scheduled(_controller: Scheduled, env: Env, ctx: Context): void {
    ctx.waitUntil(scheduledSync(env));
  },
};
