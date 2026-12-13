// Writes the Vercel Build Output (v3) to .vercel/output/: one ESM bundle for
// every route, and the cron that runs /api/sync. Vercel deploys it as-is.
// scripts/check-build.mjs runs the result.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pkg = fileURLToPath(new URL("..", import.meta.url));
const out = new URL("../.vercel/output/", import.meta.url);

// How often /api/sync runs (and so writes to the chain): a 5-field cron
// expression in UTC, read at build time (set SYNC_SCHEDULE in the Vercel
// project and redeploy to change it). Keep LOOKBACK_HOURS well above it.
const DEFAULT_SYNC_SCHEDULE = "*/15 * * * *";
const syncSchedule = process.env.SYNC_SCHEDULE?.trim() || DEFAULT_SYNC_SCHEDULE;
if (!/^\S+( \S+){4}$/.test(syncSchedule) || /[^0-9*/,\- ]/.test(syncSchedule))
  throw new Error(
    `SYNC_SCHEDULE is not a 5-field cron expression: ${syncSchedule}`,
  );

const CONFIG = {
  version: 3,
  routes: [{ src: "^/(.*)$", dest: "/api/bridge?__path=/$1" }],
  // Vercel Cron calls GET with `Authorization: Bearer $CRON_SECRET`.
  crons: [{ path: "/api/sync", schedule: syncSchedule }],
};

fs.rmSync(out, { recursive: true, force: true });
const dir = new URL("functions/api/bridge.func/", out);
fs.mkdirSync(dir, { recursive: true });
await build({
  stdin: {
    contents: `export { bridgeHandler as default } from "./src/vercel/functions.ts";`,
    resolveDir: pkg,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  outfile: fileURLToPath(new URL("index.mjs", dir)),
  logLevel: "warning",
});
fs.writeFileSync(
  new URL(".vc-config.json", dir),
  `${JSON.stringify(
    {
      runtime: "nodejs24.x",
      handler: "index.mjs",
      launcherType: "Nodejs",
      shouldAddHelpers: false,
      maxDuration: 60,
    },
    null,
    2,
  )}\n`,
);
fs.writeFileSync(
  new URL("config.json", out),
  `${JSON.stringify(CONFIG, null, 2)}\n`,
);
console.log(`built ${fileURLToPath(out)}`);
