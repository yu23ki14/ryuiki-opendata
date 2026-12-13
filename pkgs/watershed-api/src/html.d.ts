// Bundled as text: `.html` by the Workers bundler's default module rules,
// `.csv` through the `with { type: "text" }` import attribute (esbuild).
declare module "*.html" {
  const text: string;
  export default text;
}
