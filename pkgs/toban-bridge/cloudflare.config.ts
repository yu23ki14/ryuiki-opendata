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
 * identity's LOOKUP_READ_SECRET), TURNKEY_API_PUBLIC_KEY / TURNKEY_API_PRIVATE_KEY
 * (Keeper "Turnkey API key: ryuiki-toban-bridge (ryuiki toban-bridge)"; the
 * private key is 64 hex without `:p256`) and KUKAN_API_TOKEN. A missing setting
 * is a 503 naming it (the Cron Trigger logs `not_configured`).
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
      // Turnkey signs every write (#65; AGENTS.md > Turnkey). Identifiers, not
      // credentials: the API key pair is the two TURNKEY_API_* secrets.
      TURNKEY_API_BASE_URL: bindings.text("https://api.turnkey.com"),
      // The "Toban" organization, shared with Toban's Discord bot.
      TURNKEY_ORGANIZATION_ID: bindings.text(
        "24cfae8c-aae0-4341-8492-295057f66bac",
      ),
      // Wallet "ryuiki-toban-bridge", m/44'/60'/0'/0/0.
      TURNKEY_SIGNER_ADDRESS: bindings.text(
        "0x0d7664bcCCb4637a96cBC819853e556ffFAFdC9c",
      ),
      // Toban workspace 1901 on Base (#66). The "データ管理者" hat the admin
      // put on TURNKEY_SIGNER_ADDRESS (0x0000076d.0001.0002) and the
      // workspace's HatsFractionTokenModule (Toban subgraph: Workspace 1901).
      CHAIN_ID: bindings.text("8453"),
      RPC_URL: bindings.text("https://mainnet.base.org"),
      SHARE_HAT_ID: bindings.text(
        "0x0000076d00010002000000000000000000000000000000000000000000000000",
      ),
      HATS_FRACTION_TOKEN_MODULE_ADDRESS: bindings.text(
        "0xaa22ae5007dac0889fdd959fb3f5b494701aea3a",
      ),
    },
  },
});
