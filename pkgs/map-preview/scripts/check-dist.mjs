// Smoke check for the Workers build (`cf build` → .cloudflare/output/v1/):
// the Worker bundle is there; the MapLibre worker is emitted (without it the
// deployed map is blank); every static asset fits Workers static assets (25 MiB
// a file, 20,000 files on the free plan); every layer in __layers/index.json
// exists at the path the app fetches, and only published data is in it:
// GeoJSON from data/watersheds/ and the release asset pinned in release.json,
// which is not an asset but is served by the Worker (worker/index.ts).
import fs from "node:fs";
import path from "node:path";

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 20_000;

const pkg = path.resolve(import.meta.dirname, "..");
const out = path.join(pkg, ".cloudflare/output/v1/workers/default");
const assets = path.join(out, "assets");
const pin = JSON.parse(fs.readFileSync(path.join(pkg, "release.json"), "utf8"));
const releaseId = `release/${pin.tag}/${pin.asset}`;
const problems = [];

if (!fs.existsSync(path.join(out, "bundle/index.js")))
  problems.push("Worker bundle missing (bundle/index.js)");
const files = fs
  .readdirSync(assets, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile())
  .map((d) => path.join(d.parentPath, d.name));
if (files.length > MAX_FILES)
  problems.push(`${files.length} static assets (Workers limit ${MAX_FILES})`);
for (const file of files) {
  const { size } = fs.statSync(file);
  if (size > MAX_FILE_BYTES)
    problems.push(
      `${path.relative(assets, file)}: ${size} bytes (Workers limit 25 MiB a file)`,
    );
}
if (
  !fs
    .readdirSync(path.join(assets, "assets"))
    .some((f) => f.startsWith("maplibre-gl-worker"))
)
  problems.push("maplibre-gl worker missing from assets/ (setWorkerUrl)");

const list = JSON.parse(
  fs.readFileSync(path.join(assets, "__layers/index.json"), "utf8"),
);
const release = list.find((l) => l.id === releaseId);
if (!release) problems.push(`${releaseId}: missing from __layers/index.json`);
else if (release.bytes !== pin.bytes)
  problems.push(`${releaseId}: size differs from release.json`);
for (const { id, bytes } of list) {
  const file = path.join(assets, "__layers", id);
  if (id === releaseId) {
    if (fs.existsSync(file))
      problems.push(`${id}: must not be a static asset (the Worker serves it)`);
    continue;
  }
  if (!(id.startsWith("data/watersheds/") && id.endsWith(".geojson")))
    problems.push(`${id}: not a published layer (data/watersheds/*.geojson)`);
  if (!fs.existsSync(file)) problems.push(`${id}: missing from assets`);
  else if (fs.statSync(file).size !== bytes)
    problems.push(`${id}: size differs from index`);
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`check-dist: ${files.length} asset(s), ${list.length} layer(s) OK`);
