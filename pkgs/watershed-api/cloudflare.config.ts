import { defineConfig } from "cf/config";

/**
 * Cloudflare config for the watershed API Worker (read by `cf dev` /
 * `cf deploy`; see AGENTS.md > Deploy). No secrets and no bindings: the
 * attribute CSVs are bundled, polygons are Range reads of the GitHub release.
 */
export default defineConfig({
  worker: {
    name: "ryuiki-watershed-api",
    compatibilityDate: "2026-12-01",
    // node:fs/promises and process.env are imported by src/load.ts and src/tiles.ts
    // (used only by the local/stdio paths, never called in the Worker).
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/worker.ts",
    // The only public entry; `cf deploy` keeps its DNS record and certificate.
    domains: ["resolver.ryuiki.org"],
    workersDev: false,
    observability: { enabled: true, headSamplingRate: 1 },
  },
});
