// CSV files are inlined as text: by esbuild for Vercel (scripts/build.mjs, loader
// "text"), and by the Worker build (cloudflare.config.ts).
declare module "*.csv" {
  const text: string;
  export default text;
}

// The landing page, inlined into the Worker (src/worker.ts).
declare module "*.html" {
  const text: string;
  export default text;
}
