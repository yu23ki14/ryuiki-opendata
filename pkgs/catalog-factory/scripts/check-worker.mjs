// Runs the Worker bundle that `cf build` wrote (.cloudflare/output) in local
// workerd (Miniflare), with no network: every outbound fetch goes to the
// handler below, which serves the test parquet by Range and refuses the rest.
// Catches what Node tests cannot: workerd's module conditions (hyparquet's
// browser build), nodejs_compat, unbound `fetch`, the inlined data files.
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const PARQUET_URL = "https://parquet.test/watersheds.parquet";
const parquet = fs.readFileSync(
  new URL("../test/fixtures/watersheds-sample.parquet", import.meta.url),
);
const workerDir = new URL(
  "../.cloudflare/output/v1/workers/default/",
  import.meta.url,
);
const config = JSON.parse(
  fs.readFileSync(new URL("worker.config.json", workerDir), "utf8"),
);
assert.equal(config.name, "ryuiki-catalog-factory");
assert.deepEqual(config.observability, { enabled: false });
const bundle = new URL("bundle/", workerDir);
const { manifest } = config;
assert.equal(manifest.type, "complete");

const outbound = [];
function serve(request) {
  outbound.push(`${request.method} ${request.url}`);
  if (request.url !== PARQUET_URL)
    return new Response("no network in checks", { status: 599 });
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (!range)
    return new Response(request.method === "HEAD" ? null : parquet, {
      headers: { "content-length": String(parquet.length) },
    });
  const start = Number(range[1]);
  const end = range[2] ? Number(range[2]) + 1 : parquet.length;
  return new Response(parquet.subarray(start, end), {
    status: 206,
    headers: {
      "content-range": `bytes ${start}-${end - 1}/${parquet.length}`,
      "content-length": String(end - start),
    },
  });
}

const mf = new Miniflare({
  workers: [
    {
      config: {
        ...config,
        manifest: {
          mainModule: manifest.mainModule,
          modules: Object.fromEntries(
            Object.entries(manifest.modules).map(([name, { type }]) => [
              name,
              {
                type,
                contents: fs.readFileSync(
                  fileURLToPath(new URL(name, bundle)),
                  "utf8",
                ),
              },
            ]),
          ),
        },
        env: {
          ...config.env,
          WATERSHED_PARQUET: { type: "text", value: PARQUET_URL },
        },
      },
      dev: { outboundService: { type: "fetcher", handler: serve } },
    },
  ],
});

const base = "https://factory.test";
const rpc = (path, method, params = {}, headers = {}) =>
  mf.dispatchFetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
const INIT = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "check", version: "0" },
};

try {
  const page = await mf.dispatchFetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /登録ファクトリー/);

  for (const [path, headers] of [
    ["/mcp", {}],
    ["/mcp", { authorization: "Bearer t0k3n" }],
    ["/mcp/t0k3n", {}],
  ]) {
    const res = await rpc(path, "initialize", INIT, headers);
    assert.equal(res.status, 200, path);
    assert.equal(
      (await res.json()).result.serverInfo.name,
      "ryuiki-catalog-factory",
    );
  }
  assert.equal(
    (await rpc("/mcp/aaa", "initialize", INIT, { authorization: "Bearer bbb" }))
      .status,
    400,
  );
  assert.equal((await mf.dispatchFetch(`${base}/mcp`)).status, 405);

  const tools = await (await rpc("/mcp", "tools/list")).json();
  assert.ok(
    tools.result.tools.some((t) => t.name === "tag_watersheds"),
    "tools/list",
  );

  // A write tool without a token: 401 no_token, and KUKAN is never called.
  const call = await (
    await rpc("/mcp", "tools/call", {
      name: "validate_draft",
      arguments: { name: "x" },
    })
  ).json();
  assert.match(call.result.content[0].text, /no_token/);

  const info = await (
    await rpc("/mcp", "tools/call", {
      name: "get_watershed_geometry",
      arguments: { id: "830307" },
    })
  ).json();
  assert.equal(info.result.isError, false);
  assert.equal(
    info.result.structuredContent.geojson_url,
    `${base}/geometry/830307.geojson`,
  );

  const geo = await mf.dispatchFetch(`${base}/geometry/830307.geojson`);
  assert.equal(geo.status, 200);
  const feature = await geo.json();
  assert.equal(feature.properties.name, "相模川");
  assert.equal(feature.properties.simplified, false);
  assert.equal(
    (await mf.dispatchFetch(`${base}/geometry/999999.geojson`)).status,
    404,
  );
  assert.ok(
    outbound.every((o) => o.endsWith(PARQUET_URL)),
    `unexpected outbound: ${outbound.join(", ")}`,
  );
  console.log("check-worker: OK");
} finally {
  await mf.dispose();
}
