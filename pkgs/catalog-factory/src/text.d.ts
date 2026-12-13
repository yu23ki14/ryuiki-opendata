// CSV files are inlined as text by the Worker build (`with { type: "text" }`
// in src/worker.ts).
declare module "*.csv" {
  const text: string;
  export default text;
}

// The landing page, inlined into the Worker (src/worker.ts).
declare module "*.html" {
  const text: string;
  export default text;
}
