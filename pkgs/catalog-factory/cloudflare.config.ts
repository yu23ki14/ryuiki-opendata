import { bindings, defineConfig } from "cf/config";

/**
 * Cloudflare config for the factory Worker (read by `cf dev` / `cf deploy`;
 * see AGENTS.md > Deploy). No secret: each caller sends its own KUKAN token.
 *
 * Observability is off: Workers Logs, traces and Issues record the request
 * URL, and `/mcp/<token>` puts a KUKAN token in the path (only query strings
 * can be redacted). Do not turn it on.
 */
export default defineConfig({
  worker: {
    name: "ryuiki-catalog-factory",
    compatibilityDate: "2026-12-01",
    // Buffer, and node:fs imported (not called) by watershed-api's loader.
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/worker.ts",
    workersDev: true,
    observability: { enabled: false },
    env: {
      // The test KUKAN. Never the production KUKAN while IDs are v0.
      KUKAN_URL: bindings.text("https://catalog.ryuiki.org"),
      KUKAN_ORG: bindings.text("ryuiki-opendata"),
    },
  },
});
