import { defineConfig } from "vitest/config";

// src/worker.ts imports the attribute CSVs and the landing page as text, the
// way the Workers bundler does (esbuild `with { type: "text" }`, `.html` rule).
export default defineConfig({
  plugins: [
    {
      name: "text-modules",
      enforce: "pre",
      transform(code, id) {
        if (/\.(csv|html)$/.test(id.split("?")[0]))
          return { code: `export default ${JSON.stringify(code)};`, map: null };
      },
    },
  ],
});
