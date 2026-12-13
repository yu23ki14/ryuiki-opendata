// Bundled as text (src/worker.ts): `.csv` through the `with { type: "text" }`
// import attribute (esbuild), `.html` by the Workers bundler's default module
// rules. vitest.config.ts does the same for tests.
declare module "*.csv" {
  const text: string;
  export default text;
}
declare module "*.html" {
  const text: string;
  export default text;
}
