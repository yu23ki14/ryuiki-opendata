// Runs the built Vercel function (.vercel/output) behind config.json's routes,
// without the network: the connect page answers, /api/sync refuses a request
// without the cron secret, and a missing setting is a 503 naming it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";

const out = new URL("../.vercel/output/", import.meta.url);
const build = fileURLToPath(new URL("build.mjs", import.meta.url));
const readConfig = () =>
  JSON.parse(fs.readFileSync(new URL("config.json", out), "utf8"));

// SYNC_SCHEDULE sets the cron; a malformed one fails the build.
const run = (schedule) =>
  spawnSync(process.execPath, [build], {
    env: { ...process.env, SYNC_SCHEDULE: schedule },
    encoding: "utf8",
  });
assert.equal(run("0 3 * * *").status, 0);
assert.deepEqual(readConfig().crons, [
  { path: "/api/sync", schedule: "0 3 * * *" },
]);
assert.notEqual(run("every hour").status, 0);
assert.equal(run("").status, 0);
const config = readConfig();
assert.deepEqual(config.crons, [
  { path: "/api/sync", schedule: "*/15 * * * *" },
]);
const fn = new URL("functions/api/bridge.func/", out);
const vc = JSON.parse(fs.readFileSync(new URL(".vc-config.json", fn), "utf8"));
const handler = (await import(new URL(vc.handler, fn).href)).default;

function rewrite(raw) {
  const url = new URL(raw, "http://x");
  for (const r of config.routes) {
    const m = new RegExp(r.src).exec(url.pathname);
    if (!m) continue;
    const dest = new URL(
      r.dest.replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? ""),
      "http://x",
    );
    for (const [k, v] of url.searchParams) dest.searchParams.append(k, v);
    return dest;
  }
  return url;
}

const server = http.createServer((req, res) => {
  const dest = rewrite(req.url);
  assert.equal(dest.pathname, "/api/bridge");
  req.url = dest.pathname + dest.search;
  return handler(req, res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;

for (const k of Object.keys(process.env))
  if (/^(KUKAN|TOBAN|CHAIN|RPC|HATS|THX|THANKS|BRIDGE|CRON|VERIFIER)/.test(k))
    delete process.env[k];

try {
  const page = await fetch(`${base}/connect`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<form method="post" action="\/connect">/);

  const unconfigured = await fetch(`${base}/api/sync`);
  assert.equal(unconfigured.status, 503);
  assert.match((await unconfigured.json()).detail, /is not set/);

  Object.assign(process.env, {
    KUKAN_API_URL: "http://kukan.invalid",
    KUKAN_API_TOKEN: "kukan_x",
    TOBAN_IDENTITY_URL: "http://identity.invalid",
    TOBAN_LOOKUP_SECRET: "s",
    CHAIN_ID: "84532",
    RPC_URL: "http://rpc.invalid",
    BRIDGE_PRIVATE_KEY: `0x${"11".repeat(32)}`,
    HATS_ADDRESS: `0x${"22".repeat(20)}`,
    HATS_TIME_FRAME_MODULE_ADDRESS: `0x${"33".repeat(20)}`,
    CONTRIBUTOR_HAT_ID: "1",
    CRON_SECRET: "cron-secret",
  });
  const noSecret = await fetch(`${base}/api/sync`);
  assert.equal(noSecret.status, 401);
  const wrong = await fetch(`${base}/api/sync`, {
    headers: { authorization: "Bearer nope" },
  });
  assert.equal(wrong.status, 401);
  console.log("check-build: ok");
} finally {
  server.close();
}
