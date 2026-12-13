// Before a deploy: the release asset pinned in release.json is downloaded (or
// read from node_modules/.cache/map-preview/) and its size and sha256 checked.
// The Worker serves that asset from GitHub by Range and can only check its
// size, so a replaced asset or a wrong pin stops the deploy here.
import fs from "node:fs";
import path from "node:path";
import { loadRelease, type ReleasePin, releaseUrl } from "../server/release.ts";

const pkg = path.resolve(import.meta.dirname, "..");
const pin: ReleasePin = JSON.parse(
  fs.readFileSync(path.join(pkg, "release.json"), "utf8"),
);
await loadRelease(pin, path.join(pkg, "node_modules/.cache/map-preview"));
console.log(`check-release: ${releaseUrl(pin)} matches release.json`);
