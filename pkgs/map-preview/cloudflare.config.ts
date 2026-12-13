import { defineConfig } from "cf/config";

/**
 * Cloudflare config for the map viewer (read by the Cloudflare Vite plugin in
 * vite.config.ts and by `cf deploy`; see AGENTS.md > Deploy).
 *
 * Static assets are Vite's client build (.cloudflare/output/v1/workers/
 * default/assets after `cf build`). They are matched
 * first; the Worker (worker/index.ts) only answers the release asset pinned
 * in release.json, which is over the 25 MiB static-asset limit and is proxied
 * from GitHub by Range.
 */
export default defineConfig({
  worker: {
    name: "ryuiki-map-preview",
    compatibilityDate: "2026-12-01",
    entrypoint: "worker/index.ts",
    domains: ["map.ryuiki.org"],
    workersDev: true,
    observability: { enabled: true, headSamplingRate: 1 },
  },
});
