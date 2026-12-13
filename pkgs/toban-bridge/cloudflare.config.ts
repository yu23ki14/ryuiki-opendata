import { bindings, defineConfig, triggers } from "cf/config";
import { syncSchedule } from "./src/schedule.ts";

/**
 * Cloudflare config for the bridge Worker (read by `cf dev` / `cf deploy`;
 * see AGENTS.md > Deploy).
 *
 * Plain vars are below. Secrets are set on the Worker with
 * `cf workers secrets update <NAME> --worker ryuiki-toban-bridge` (local dev:
 * `.dev.vars`): VERIFIER_PRIVATE_KEY (Keeper "toban-bridge KUKAN verifier key
 * (base)"), TOBAN_LOOKUP_SECRET (Keeper "CF lookup read secret", = the Base
 * identity's LOOKUP_READ_SECRET), and, once #45 decides them, the other sync
 * settings in `.dev.vars.example`. A missing one is a 503 naming it (the
 * Cron Trigger logs `not_configured`).
 *
 * SYNC_SCHEDULE (5-field UTC cron, default every 15 min) is read from the
 * environment of `cf deploy`, so changing it needs a redeploy.
 */
export default defineConfig({
  worker: {
    name: "ryuiki-toban-bridge",
    compatibilityDate: "2026-12-01",
    // node:crypto (timingSafeEqual, randomUUID) and Buffer.
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/worker.ts",
    domains: ["toban-bridge.ryuiki.org"],
    workersDev: true,
    triggers: [
      triggers.scheduled({ schedule: syncSchedule(process.env.SYNC_SCHEDULE) }),
    ],
    observability: { enabled: true, headSamplingRate: 1 },
    env: {
      KUKAN_API_URL: bindings.text("https://catalog.ryuiki.org"),
      KUKAN_SITE_URL: bindings.text("https://catalog.ryuiki.org"),
      // Base (decided 2026-12-13). Toban is generalizing its /connect page
      // to every provider; until /connect/kukan exists the redirect 404s.
      TOBAN_APP_URL: bindings.text("https://toban.xyz"),
      TOBAN_IDENTITY_URL: bindings.text(
        "https://toban-identity-base.kawabeyuki23.workers.dev",
      ),
    },
  },
});
