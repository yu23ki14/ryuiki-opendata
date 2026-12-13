// Bundles src/worker.ts roughly the way `cf deploy` (Wrangler's esbuild) does
// and checks it builds offline and stays under the Workers Free script limit
// (3 MB gzip; the attribute CSVs are inlined, so it grows with the data). It
// does not run the bundle: `dev:worker` and the deploy do that in workerd.
// `pnpm watershed-api deploy:worker:dry` prints Wrangler's own figure.
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const LIMIT = 3 * 1024 * 1024;

const result = await build({
  entryPoints: [new URL("../src/worker.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  conditions: ["workerd", "worker", "browser"],
  mainFields: ["module", "main"],
  // nodejs_compat provides these at runtime.
  external: ["node:*"],
  loader: { ".html": "text" },
  logLevel: "warning",
});
const bytes = result.outputFiles[0].contents;
const gz = gzipSync(bytes).length;
const kib = (n) => `${(n / 1024).toFixed(0)} KiB`;
if (gz > LIMIT) {
  console.error(
    `check-worker: ${kib(gz)} gzip exceeds the 3 MB Workers Free limit`,
  );
  process.exit(1);
}
console.log(`check-worker: OK (${kib(bytes.length)}, ${kib(gz)} gzip)`);
