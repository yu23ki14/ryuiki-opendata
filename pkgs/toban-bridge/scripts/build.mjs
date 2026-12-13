// Writes the Vercel Build Output (v3) to .vercel/output/: one ESM bundle for
// every route, and the cron that runs /api/sync. Vercel deploys it as-is.
// scripts/check-build.mjs runs the result.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pkg = fileURLToPath(new URL("..", import.meta.url));
const out = new URL("../.vercel/output/", import.meta.url);

export const CONFIG = {
  version: 3,
  routes: [{ src: "^/(.*)$", dest: "/api/bridge?__path=/$1" }],
  // Vercel Cron calls GET with `Authorization: Bearer $CRON_SECRET`.
  crons: [{ path: "/api/sync", schedule: "*/15 * * * *" }],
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
