/**
 * tag_watersheds when the footprint step fails unexpectedly (a bug, not bad
 * GeoJSON): a clear refusal that says what to do, never a bare TypeError.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { releaseInfo } from "@ryuiki/watershed-api/src/load";
import { fixtureService, rect } from "@ryuiki/watershed-api/test/fixture";
import { asyncBufferFromFile } from "hyparquet";
import { expect, it, vi } from "vitest";
import { Factory } from "../src/factory";
import { GeometryReader } from "../src/geometry";
import { handle } from "../src/http";
import { BASE, FakeKukan, ORG } from "./fakeKukan";
import { FIXTURE_PARQUET } from "./fixture";

vi.mock("../src/footprint", () => ({
  footprint: () => {
    throw new TypeError("undefined is not iterable");
  },
}));

it("an unexpected footprint failure is a 422 that points to geojson", async () => {
  const kukan = new FakeKukan({ k: { id: "u", editorOf: [ORG.id] } });
  const factory = new Factory(
    fixtureService(),
    new GeometryReader(() => asyncBufferFromFile(FIXTURE_PARQUET)),
    releaseInfo("watersheds.parquet"),
    { baseUrl: BASE, org: ORG.name, fetch: kukan.fetch },
  );
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://factory.test/mcp"), {
      requestInit: { headers: { authorization: "Bearer k" } },
      fetch: (input, init) => handle(new Request(input, init), factory),
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args }))
      .structuredContent as Record<string, unknown>;
  await call("create_or_update_draft", {
    name: "ws-fail",
    title: "t",
    notes: "n",
    extras: {},
  });
  const r = await call("tag_watersheds", {
    name: "ws-fail",
    tagging: "admin-overlap",
    geojson: {
      type: "Polygon",
      coordinates: [rect(139.16, 35.59, 139.2, 35.62)],
    },
  });
  expect(r.error).toBe("unprocessable_geojson");
  expect(String(r.message)).toContain("undefined is not iterable");
  expect(String(r.message)).toContain("geojson");
  await client.close();
});
