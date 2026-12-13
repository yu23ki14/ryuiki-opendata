import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import {
  contentTypeFor,
  findLayers,
  type LayerEntry,
  parseRange,
  resolveLayer,
} from "./server/layers.ts";
import { type ReleasePin, releaseLayerId } from "./server/releasePin.ts";
import { INDEX_FILE, LAYER_INDEX, LAYERS_BASE } from "./src/layerUrls.ts";

const pkgDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(pkgDir, "../..");
const releasePin: ReleasePin = JSON.parse(
  fs.readFileSync(path.join(pkgDir, "release.json"), "utf8"),
);

/**
 * Layers at `/__layers/index.json` (list) and `/__layers/<id>` (file).
 * Dev: served live from the repo (with HTTP Range, which PMTiles needs), local
 * scratch outputs included.
 * Build: written into the static assets (Vite's client build): published
 * data/watersheds/ GeoJSON, and an index that also lists the release asset
 * pinned in release.json, which the Worker serves (worker/index.ts).
 */
function layers(): Plugin {
  return {
    name: "ryuiki-layers",
    configureServer(server) {
      server.middlewares.use(`/${LAYERS_BASE}`, (req, res) => {
        let id: string;
        try {
          id = decodeURIComponent(
            (req.url ?? "/").split("?")[0].replace(/^\/+/, ""),
          );
        } catch {
          res.statusCode = 400;
          res.end("bad request");
          return;
        }
        if (id === INDEX_FILE) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(findLayers(repoRoot, { local: true })));
          return;
        }
        const file = resolveLayer(repoRoot, id);
        if (!file) {
          res.statusCode = 404;
          res.end("not found");
          return;
        }
        const size = fs.statSync(file).size;
        const range = parseRange(req.headers.range, size);
        res.setHeader("content-type", contentTypeFor(id));
        res.setHeader("accept-ranges", "bytes");
        if (range === "unsatisfiable") {
          res.statusCode = 416;
          res.setHeader("content-range", `bytes */${size}`);
          res.end();
          return;
        }
        const { start, end } = range ?? { start: 0, end: size - 1 };
        if (range) {
          res.statusCode = 206;
          res.setHeader("content-range", `bytes ${start}-${end}/${size}`);
        }
        res.setHeader("content-length", String(end - start + 1));
        if (req.method === "HEAD" || size === 0) {
          res.end();
          return;
        }
        fs.createReadStream(file, { start, end }).pipe(res);
      });
    },
    generateBundle() {
      // Only the client build carries the static assets.
      if (this.environment.name !== "client") return;
      const list: LayerEntry[] = findLayers(repoRoot);
      for (const { id } of list) {
        this.emitFile({
          type: "asset",
          // Raw id: the static host decodes the request path from layerPath().
          fileName: `${LAYERS_BASE}/${id}`,
          source: fs.readFileSync(path.join(repoRoot, id)),
        });
      }
      // Over the 25 MiB static-asset limit: listed here, served by the Worker.
      list.push({ id: releaseLayerId(releasePin), bytes: releasePin.bytes });
      this.emitFile({
        type: "asset",
        fileName: LAYER_INDEX,
        source: JSON.stringify(list),
      });
    },
  };
}

export default defineConfig(({ command, mode }) => {
  // The public OSM tile servers must not back a public site, so a build for
  // deploy (`pnpm map-preview run deploy` sets MAP_PREVIEW_DEPLOY) needs the
  // MapTiler key (see AGENTS.md). Local/CI builds may omit it.
  if (
    command === "build" &&
    process.env.MAP_PREVIEW_DEPLOY &&
    !loadEnv(mode, pkgDir).VITE_MAPTILER_KEY
  ) {
    throw new Error(
      "VITE_MAPTILER_KEY is not set. Put it in pkgs/map-preview/.env.local (see .env.example) before deploying.",
    );
  }
  return {
    // Unit tests (Vitest) need no Workers runtime.
    plugins: [react(), layers(), ...(process.env.VITEST ? [] : [cloudflare()])],
    // maplibre-gl's ESM build loads its worker relative to its own file;
    // pre-bundling moves it into .vite/deps and the worker then fails to load.
    optimizeDeps: { exclude: ["maplibre-gl"] },
    server: { port: 5174 },
  };
});
