import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { releaseInfo } from "@ryuiki/watershed-api/src/load";
import { fixtureService, rect } from "@ryuiki/watershed-api/test/fixture";
import { asyncBufferFromFile } from "hyparquet";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Factory } from "../src/factory";
import { GeometryReader } from "../src/geometry";
import { OVERLAP_DEFAULTS } from "../src/guide";
import { handle } from "../src/http";
import { KukanClient } from "../src/kukan";
import { kukanConfig } from "../src/load";
import { DEFAULT_LICENSE_ID } from "../src/rules";
import { BASE, FakeKukan, ORG } from "./fakeKukan";
import { FIXTURE_PARQUET } from "./fixture";

const ALICE = "kukan_alice";
const BOB = "kukan_bob";

let kukan: FakeKukan;
let factory: Factory;
const clients: Client[] = [];

beforeEach(() => {
  kukan = new FakeKukan({
    [ALICE]: { id: "user-alice", editorOf: [ORG.id] },
    [BOB]: { id: "user-bob", editorOf: [] },
  });
  factory = new Factory(
    fixtureService(),
    new GeometryReader(() => asyncBufferFromFile(FIXTURE_PARQUET)),
    releaseInfo("watersheds.parquet"),
    { baseUrl: BASE, org: ORG.name, fetch: kukan.fetch },
  );
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

async function connect(token: string | null) {
  const client = new Client({ name: "test", version: "0" });
  const headers: Record<string, string> = token
    ? { authorization: `Bearer ${token}` }
    : {};
  const transport = new StreamableHTTPClientTransport(
    new URL("https://factory.test/mcp"),
    {
      requestInit: { headers },
      fetch: (input, init) => handle(new Request(input, init), factory),
    },
  );
  await client.connect(transport);
  clients.push(client);
  return async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return {
      isError: r.isError,
      body: r.structuredContent as Record<string, unknown>,
    };
  };
}

/** 相模ダム (相模湖) — inside 830307 ⊃ 830307-5 ⊃ 830307-52 in the PMTiles fixture. */
const DAMS = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { name: "相模ダム" },
      geometry: { type: "Point", coordinates: [139.19, 35.61] },
    },
  ],
};

const CREDIT =
  "「〇〇データ」（〇〇省）をもとに流域オープンデータが加工して作成。流域ポリゴン：J-FlwDir を加工して作成";

function draftInput(name: string, sourceLicense = "CC BY 4.0") {
  return {
    name,
    title: "相模川のダム",
    notes: "相模川の流域にあるダム。",
    extras: {
      source_url: "https://example.jp/dams",
      source_license: sourceLicense,
      credit: CREDIT,
      derived_from: "〇〇データ 2024",
      retrieved_at: "2026-12-01T09:00:00+09:00",
    },
  };
}

async function upload(
  call: Awaited<ReturnType<typeof connect>>,
  name: string,
  role: string,
  filename: string,
  content: string,
) {
  const u = await call("get_upload_url", {
    name,
    filename,
    content_type: filename.endsWith(".md")
      ? "text/markdown"
      : "application/geo+json",
    role,
  });
  expect(u.isError, JSON.stringify(u.body)).toBe(false);
  const id = String(u.body.resource_id);
  expect(String(u.body.upload_url)).toMatch(/^https:\/\/s3\.test\//);
  kukan.put(id, content); // the agent's own PUT, outside the MCP server
  const c = await call("complete_upload", { name, resource_id: id });
  expect(c.isError, JSON.stringify(c.body)).toBe(false);
  return id;
}

describe("registering a draft", () => {
  it("creates the draft as the caller, uploads, tags with ancestors and validates", async () => {
    const call = await connect(ALICE);
    const created = await call(
      "create_or_update_draft",
      draftInput("ws-sagami-dams"),
    );
    expect(created.isError, JSON.stringify(created.body)).toBe(false);
    expect(created.body.created).toBe(true);

    const pkg = kukan.packages.find((p) => p.name === "ws-sagami-dams");
    expect(pkg?.state).toBe("draft");
    expect(pkg?.creatorUserId).toBe("user-alice");
    expect(pkg?.licenseId).toBe(DEFAULT_LICENSE_ID);
    expect(pkg?.ownerOrg).toBe(ORG.id);
    expect(pkg?.extras?.factory).toMatch(/^ryuiki-catalog-factory@/);

    const data = await upload(
      call,
      "ws-sagami-dams",
      "data",
      "dams.geojson",
      JSON.stringify(DAMS),
    );
    await upload(
      call,
      "ws-sagami-dams",
      "processing_record",
      "process.md",
      "# 処理の記録\n",
    );

    const before = await call("validate_draft", { name: "ws-sagami-dams" });
    expect(before.body.ok).toBe(false);
    expect(JSON.stringify(before.body.errors)).toContain("tag_watersheds");

    const tagged = await call("tag_watersheds", {
      name: "ws-sagami-dams",
      tagging: "point",
      resource_id: data,
    });
    expect(tagged.isError, JSON.stringify(tagged.body)).toBe(false);
    expect(tagged.body.watershed_ids).toEqual([
      "830307",
      "830307-5",
      "830307-52",
    ]);
    expect(pkg?.extras?.watershed_ids).toEqual([
      "830307",
      "830307-5",
      "830307-52",
    ]);
    expect(pkg?.extras?.watershed_id_version).toBe("v0");
    expect(pkg?.extras?.watershed_tagging).toBe("point");
    // Tagging kept the agent's extras.
    expect(pkg?.extras?.source_url).toBe("https://example.jp/dams");

    const v = await call("validate_draft", { name: "ws-sagami-dams" });
    expect(v.body.errors).toEqual([]);
    expect(v.body.ok).toBe(true);

    // Updating metadata keeps the server-written tags.
    const again = await call(
      "create_or_update_draft",
      draftInput("ws-sagami-dams"),
    );
    expect(again.body.created).toBe(false);
    expect(pkg?.extras?.watershed_ids).toEqual([
      "830307",
      "830307-5",
      "830307-52",
    ]);

    expect(
      kukan.calls.filter(
        (c) => /publish|purge|restore/.test(c.path) || c.method === "DELETE",
      ),
    ).toEqual([]);
  });

  it("clip: tags the clip watershed and its ancestors, and refuses data outside it", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-clip"));
    const ok = await call("tag_watersheds", {
      name: "ws-clip",
      tagging: "clip",
      geojson: DAMS,
      watershed_id: "830307-5",
    });
    expect(ok.body.watershed_ids).toEqual(["830307", "830307-5"]);
    const outside = await call("tag_watersheds", {
      name: "ws-clip",
      tagging: "clip",
      geojson: DAMS,
      watershed_id: "140013",
    });
    expect(outside.isError).toBe(true);
    expect(outside.body.error).toBe("outside_watershed");
    const noId = await call("tag_watersheds", {
      name: "ws-clip",
      tagging: "clip",
      geojson: DAMS,
    });
    expect(noId.isError).toBe(true);
    // Right system, wrong sub-basin: the dam is in 830307-5, not 830307-4.
    const wrongSub = await call("tag_watersheds", {
      name: "ws-clip",
      tagging: "clip",
      geojson: DAMS,
      watershed_id: "830307-4",
    });
    expect(wrongSub.body.error).toBe("outside_watershed");
    // Only clip names its watershed; point/admin-overlap are computed.
    const pointWithId = await call("tag_watersheds", {
      name: "ws-clip",
      tagging: "point",
      geojson: DAMS,
      watershed_id: "830307-4",
    });
    expect(pointWithId.body.error).toBe("bad_request");
  });

  it("clip: one watershed, given as an array or a string, is recorded in clip_watershed_ids", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-clip-one"));
    for (const ids of [["830307-5"], "830307-5"]) {
      const r = await call("tag_watersheds", {
        name: "ws-clip-one",
        tagging: "clip",
        geojson: DAMS,
        watershed_ids: ids,
      });
      expect(r.isError, JSON.stringify(r.body)).toBe(false);
      expect(r.body.watershed_ids).toEqual(["830307", "830307-5"]);
      expect(r.body.clip_watershed_ids).toEqual(["830307-5"]);
      expect(r.body.warnings).toEqual([]);
      const pkg = kukan.packages.find((p) => p.name === "ws-clip-one");
      expect(pkg?.extras?.clip_watershed_ids).toEqual(["830307-5"]);
    }
  });

  it("clip: four watersheds → their union with ancestors; repeating the call changes nothing; a new call replaces every tag", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-clip-four"));
    const poly = (w: number, s: number, e: number, n: number) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [rect(w, s, e, n)] },
    });
    // One piece inside each clip unit (two systems).
    const pieces = [
      poly(139.11, 35.6, 139.14, 35.62), // 830307-4
      poly(139.16, 35.59, 139.165, 35.6), // 830307-5, outside 830307-52
      poly(139.18, 35.61, 139.19, 35.62), // 830307-52
      poly(139.47, 35.36, 139.5, 35.38), // 140013-5
    ];
    const args = {
      name: "ws-clip-four",
      tagging: "clip",
      geojson: { type: "FeatureCollection", features: pieces },
      watershed_ids: ["830307-52", "140013-5", "830307-4", "830307-5"],
    };
    const first = await call("tag_watersheds", args);
    expect(first.isError, JSON.stringify(first.body)).toBe(false);
    expect(first.body.watershed_ids).toEqual([
      "140013",
      "830307",
      "140013-5",
      "830307-4",
      "830307-5",
      "830307-52",
    ]);
    expect(first.body.clip_watershed_ids).toEqual([
      "140013-5",
      "830307-4",
      "830307-5",
      "830307-52",
    ]);
    expect(first.body.warnings).toEqual([]);
    const extrasOf = () =>
      kukan.packages.find((p) => p.name === "ws-clip-four")?.extras;
    const after = structuredClone(extrasOf());
    expect(after?.watershed_tagging).toBe("clip");

    const again = await call("tag_watersheds", args);
    expect(again.body).toEqual(first.body);
    expect(extrasOf()).toEqual(after);

    // Data reaching into 140013 outside 140013-5: same tags, and a warning.
    const wider = await call("tag_watersheds", {
      ...args,
      geojson: {
        type: "FeatureCollection",
        features: [...pieces, poly(139.47, 35.31, 139.5, 35.33)],
      },
    });
    expect(wider.body.watershed_ids).toEqual(first.body.watershed_ids);
    expect(wider.body.warnings).toEqual([
      expect.objectContaining({ field: "watershed_ids" }),
    ]);

    // A later call with one unit replaces the tags, it does not add to them.
    const one = await call("tag_watersheds", {
      ...args,
      geojson: DAMS,
      watershed_ids: ["830307-5"],
    });
    expect(one.body.watershed_ids).toEqual(["830307", "830307-5"]);
    expect(extrasOf()?.clip_watershed_ids).toEqual(["830307-5"]);

    // point drops the clip list.
    await call("tag_watersheds", {
      name: "ws-clip-four",
      tagging: "point",
      geojson: DAMS,
    });
    expect(extrasOf()?.clip_watershed_ids).toBeUndefined();

    // An unknown ID among them refuses the whole call.
    const unknown = await call("tag_watersheds", {
      ...args,
      watershed_ids: ["830307-5", "999999"],
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.body.error).toBe("not_found");
  });

  it("admin-overlap: a polygon only touching a neighbour at the boundary does not tag it", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-touch"));
    // In 830307-5, its west edge ~9 m over 830307-4 (as a 小地域 polygon drawn
    // from other data would): intersect hits both units at level 2.
    const area = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "小地域" },
          geometry: {
            type: "Polygon",
            coordinates: [rect(139.1499, 35.585, 139.165, 35.595)],
          },
        },
      ],
    };
    const hit = await factory.watersheds.intersect(area, 2);
    expect((hit.body.watersheds as { id: string }[]).map((w) => w.id)).toEqual([
      "830307-4",
      "830307-5",
    ]);
    const args = { name: "ws-touch", tagging: "admin-overlap", geojson: area };
    const r = await call("tag_watersheds", args);
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.watershed_ids).toEqual(["830307", "830307-5"]);
    expect(r.body.deepest).toBe("830307-5");
    expect(r.body.excluded).toEqual([
      expect.objectContaining({ id: "830307-4", level: 2 }),
    ]);
    const again = await call("tag_watersheds", args);
    expect(again.body).toEqual(r.body);
  });

  it("point / admin-overlap: data smaller than the minimum area still lands; points keep the units they touch", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-small"));
    // ~25 m² inside 830307-52: under 100 m², yet it lies there.
    const pond = {
      type: "Polygon",
      coordinates: [rect(139.19, 35.61, 139.19005, 35.61005)],
    };
    const small = await call("tag_watersheds", {
      name: "ws-small",
      tagging: "admin-overlap",
      geojson: pond,
    });
    expect(small.isError, JSON.stringify(small.body)).toBe(false);
    expect(small.body.watershed_ids).toEqual([
      "830307",
      "830307-5",
      "830307-52",
    ]);
    // The boundary sliver plus a point inside 830307-4: the point counts.
    const mixed = await call("tag_watersheds", {
      name: "ws-small",
      tagging: "point",
      geojson: {
        type: "GeometryCollection",
        geometries: [
          {
            type: "Polygon",
            coordinates: [rect(139.1499, 35.585, 139.165, 35.595)],
          },
          { type: "Point", coordinates: [139.12, 35.6] },
        ],
      },
    });
    expect(mixed.body.watershed_ids).toEqual(["830307"]);
    expect(mixed.body.excluded).toEqual([]);
  });

  it("clip: a clip ID the data never touches is a warning", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-clip-extra"));
    const r = await call("tag_watersheds", {
      name: "ws-clip-extra",
      tagging: "clip",
      geojson: DAMS,
      watershed_ids: ["830307-5", "140013-5"],
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.warnings).toEqual([
      expect.objectContaining({
        field: "watershed_ids",
        message: expect.stringContaining("140013-5"),
      }),
    ]);
  });

  it("a large uploaded GeoJSON is tagged, through /download when KUKAN's /json preview fails", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-large"));
    // 1,600 small polygons with fine edges (~130,000 vertices, ~4 MB) in 830307-5, west of 830307-52.
    const features = [];
    const d = 0.0004;
    for (let i = 0; i < 40; i++)
      for (let j = 0; j < 40; j++) {
        const w = 139.152 + i * d;
        const s = 35.585 + j * d;
        const ring: number[][] = [];
        for (let k = 0; k < 20; k++) ring.push([w + (d * k) / 20, s]);
        for (let k = 0; k < 20; k++) ring.push([w + d, s + (d * k) / 20]);
        for (let k = 0; k < 20; k++) ring.push([w + d - (d * k) / 20, s + d]);
        for (let k = 0; k < 20; k++) ring.push([w, s + d - (d * k) / 20]);
        ring.push(ring[0]);
        features.push({
          type: "Feature",
          properties: { code: `${i}-${j}` },
          geometry: { type: "Polygon", coordinates: [ring] },
        });
      }
    const id = await upload(
      call,
      "ws-large",
      "data",
      "large.geojson",
      JSON.stringify({ type: "FeatureCollection", features }),
    );
    kukan.jsonFailure = 502;
    const r = await call("tag_watersheds", {
      name: "ws-large",
      tagging: "admin-overlap",
      resource_id: id,
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.watershed_ids).toEqual(["830307", "830307-5"]);
    expect(r.body.simplified_m).toBeGreaterThan(0);
    expect(
      kukan.calls.some((c) => c.path.endsWith(`/resources/${id}/download`)),
    ).toBe(true);
    // KUKAN's preview limit (413) also falls back.
    kukan.jsonFailure = 413;
    const over = await call("tag_watersheds", {
      name: "ws-large",
      tagging: "admin-overlap",
      resource_id: id,
    });
    expect(over.body.watershed_ids).toEqual(["830307", "830307-5"]);
    // An external-URL resource: the redirect is not followed.
    kukan.downloadRedirect = "https://elsewhere.test/data.geojson";
    const external = await call("tag_watersheds", {
      name: "ws-large",
      tagging: "admin-overlap",
      resource_id: id,
    });
    expect(external.body.error).toBe("external_resource");
    expect(kukan.calls.some((c) => c.path.includes("elsewhere"))).toBe(false);
    kukan.downloadRedirect = undefined;
    // Other KUKAN errors are not retried.
    kukan.jsonFailure = 403;
    const denied = await call("tag_watersheds", {
      name: "ws-large",
      tagging: "admin-overlap",
      resource_id: id,
    });
    expect(denied.body.kukan_status).toBe(403);
  });

  it("a resource that is not JSON, or projected coordinates, is a 400; out of time is a 504 that writes nothing", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-bad"));
    const csv = await upload(call, "ws-bad", "data", "x.geojson", "a,b\n1,2\n");
    kukan.jsonFailure = 502;
    const notJson = await call("tag_watersheds", {
      name: "ws-bad",
      tagging: "point",
      resource_id: csv,
    });
    expect(notJson.body.error).toBe("bad_request");
    const projected = await call("tag_watersheds", {
      name: "ws-bad",
      tagging: "point",
      geojson: { type: "Point", coordinates: [-12345.6, 45678.9] },
    });
    expect(projected.body.error).toBe("bad_request");
    expect(String(projected.body.message)).toContain("WGS84");

    factory = new Factory(
      fixtureService(),
      new GeometryReader(() => asyncBufferFromFile(FIXTURE_PARQUET)),
      releaseInfo("watersheds.parquet"),
      { baseUrl: BASE, org: ORG.name, fetch: kukan.fetch, tagTimeBudgetMs: -1 },
    );
    const late = await connect(ALICE);
    const r = await late("tag_watersheds", {
      name: "ws-bad",
      tagging: "point",
      geojson: DAMS,
    });
    expect(r.body.error).toBe("timeout");
    const pkg = kukan.packages.find((p) => p.name === "ws-bad");
    expect(pkg?.extras?.watershed_ids).toBeUndefined();
  });

  it("point / admin-overlap: max_level caps how deep the tags go", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-level"));
    const tag = (args: Record<string, unknown>) =>
      call("tag_watersheds", { name: "ws-level", geojson: DAMS, ...args });
    // A municipality's table tagged by one point: deepest unit, with a warning.
    const deep = await tag({ tagging: "admin-overlap" });
    expect(deep.body.watershed_ids).toEqual([
      "830307",
      "830307-5",
      "830307-52",
    ]);
    expect(deep.body.warnings).toEqual([
      expect.objectContaining({ field: "max_level" }),
    ]);
    const one = await tag({ tagging: "admin-overlap", max_level: 1 });
    expect(one.body.watershed_ids).toEqual(["830307"]);
    expect(one.body.max_level).toBe(1);
    expect(one.body.warnings).toEqual([]);
    const two = await tag({ tagging: "point", max_level: 2 });
    expect(two.body.watershed_ids).toEqual(["830307", "830307-5"]);
    // Point data tagged as point: no warning, deepest is right.
    expect((await tag({ tagging: "point" })).body.warnings).toEqual([]);
    const clip = await tag({
      tagging: "clip",
      watershed_ids: ["830307-5"],
      max_level: 1,
    });
    expect(clip.body.error).toBe("bad_request");
    expect((await tag({ tagging: "point", max_level: 5 })).isError).toBe(true);
  });

  it("admin-overlap: the thresholds come from the config", async () => {
    // With no minimum, the sliver counts and two level-2 units stop at level 1.
    factory = new Factory(
      fixtureService(),
      new GeometryReader(() => asyncBufferFromFile(FIXTURE_PARQUET)),
      releaseInfo("watersheds.parquet"),
      {
        baseUrl: BASE,
        org: ORG.name,
        fetch: kukan.fetch,
        overlap: { minRatio: 0, minM2: 0 },
      },
    );
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-touch-0"));
    const r = await call("tag_watersheds", {
      name: "ws-touch-0",
      tagging: "admin-overlap",
      geojson: {
        type: "Polygon",
        coordinates: [rect(139.1499, 35.585, 139.165, 35.595)],
      },
    });
    expect(r.body.watershed_ids).toEqual(["830307"]);
    expect(factory.guide()).toContain("0% 未満、または 0 m²");
  });

  it("clip: validate_draft wants the watershed polygon's full credit", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-clip-credit"));
    await upload(
      call,
      "ws-clip-credit",
      "data",
      "d.geojson",
      JSON.stringify(DAMS),
    );
    await upload(
      call,
      "ws-clip-credit",
      "processing_record",
      "p.md",
      "# 記録\n",
    );
    await call("tag_watersheds", {
      name: "ws-clip-credit",
      tagging: "clip",
      geojson: DAMS,
      watershed_id: "830307",
    });
    const pkg = kukan.packages.find((p) => p.name === "ws-clip-credit");
    if (pkg?.extras) pkg.extras.clip_geometry = factory.clipVersion;
    const v = await call("validate_draft", { name: "ws-clip-credit" });
    expect(JSON.stringify(v.body.errors)).toContain("extras.credit");
    const fixed = draftInput("ws-clip-credit");
    const credit = `${fixed.extras.credit}。${factory.watersheds.envelope.credit}`;
    await call("create_or_update_draft", {
      ...fixed,
      extras: { ...fixed.extras, credit, clip_geometry: factory.clipVersion },
    });
    const ok = await call("validate_draft", { name: "ws-clip-credit" });
    expect(ok.body.errors).toEqual([]);
    // A clip draft tagged before clip_watershed_ids existed is caught.
    const stored = kukan.packages.find((p) => p.name === "ws-clip-credit");
    expect(stored?.extras?.clip_watershed_ids).toEqual(["830307"]);
    if (stored?.extras) delete stored.extras.clip_watershed_ids;
    const old = await call("validate_draft", { name: "ws-clip-credit" });
    expect(old.body.errors).toEqual([
      expect.objectContaining({ field: "extras.clip_watershed_ids" }),
    ]);
  });

  it("leaves licence judgement to the agent: no source-licence check, the agent's license_id is kept", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", {
      ...draftInput("ws-w01", "国土数値情報 非商用（旧国土情報利用約款）"),
      license_id: "other-nc",
    });
    const pkg = kukan.packages.find((p) => p.name === "ws-w01");
    expect(pkg?.licenseId).toBe("other-nc");
    await upload(call, "ws-w01", "data", "d.geojson", JSON.stringify(DAMS));
    await upload(call, "ws-w01", "processing_record", "p.md", "# 記録\n");
    await call("tag_watersheds", {
      name: "ws-w01",
      tagging: "point",
      geojson: DAMS,
    });
    // A metadata update without license_id keeps the agent's choice.
    await call(
      "create_or_update_draft",
      draftInput("ws-w01", "国土数値情報 非商用（旧国土情報利用約款）"),
    );
    expect(pkg?.licenseId).toBe("other-nc");
    const v = await call("validate_draft", { name: "ws-w01" });
    expect(v.body.errors).toEqual([]);
    expect(v.body.warnings).toEqual([]);
    expect(v.body.ok).toBe(true);
  });

  it("registers a source that cannot be CC BY 4.0 under the fitting licence ID, and refuses IDs KUKAN does not have", async () => {
    const call = await connect(ALICE);
    for (const [license_id, error] of [
      ["other-closed", false],
      ["ODbL-1.0", false],
      ["CC-BY-NC", true],
      ["notspecified", true],
    ] as const) {
      await call("create_or_update_draft", {
        ...draftInput("ws-lic", "利用条件の表示なし"),
        license_id,
      });
      const v = await call("validate_draft", { name: "ws-lic" });
      const fields = (v.body.errors as { field: string }[]).map((e) => e.field);
      expect(fields.includes("licenseId"), license_id).toBe(error);
    }
  });

  it("admin-overlap over two systems stops at level 1 and says max_level does not go deeper", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-two-systems"));
    const poly = (w: number, s: number, e: number, n: number) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [rect(w, s, e, n)] },
    });
    const geojson = {
      type: "FeatureCollection",
      features: [
        poly(139.16, 35.59, 139.2, 35.62), // 830307-5
        poly(139.46, 35.36, 139.5, 35.39), // 140013-5
      ],
    };
    const r = await call("tag_watersheds", {
      name: "ws-two-systems",
      tagging: "admin-overlap",
      geojson,
      max_level: 2,
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.watershed_ids).toEqual(["140013", "830307"]);
    expect(JSON.stringify(r.body.warnings)).toContain("max_level は上限");
    // max_level 1 asks for level 1 only: nothing to explain.
    const one = await call("tag_watersheds", {
      name: "ws-two-systems",
      tagging: "admin-overlap",
      geojson,
      max_level: 1,
    });
    expect(JSON.stringify(one.body.warnings)).not.toContain("max_level");
    // Over two level-2 units of one system: the system only, with the same note.
    const level2 = await call("tag_watersheds", {
      name: "ws-two-systems",
      tagging: "admin-overlap",
      geojson: {
        type: "FeatureCollection",
        features: [
          poly(139.11, 35.6, 139.14, 35.62), // 830307-4
          poly(139.16, 35.59, 139.2, 35.62), // 830307-5
        ],
      },
      max_level: 3,
    });
    expect(level2.body.watershed_ids).toEqual(["830307"]);
    expect(JSON.stringify(level2.body.warnings)).toContain("第2階層");
  });

  it("tag_watersheds says to pass GeoJSON when given a CSV resource", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-csv"));
    const id = await upload(call, "ws-csv", "data", "t.csv", "a,b\n1,2\n");
    const r = await call("tag_watersheds", {
      name: "ws-csv",
      tagging: "admin-overlap",
      resource_id: id,
    });
    expect(r.body.error).toBe("not_geojson");
    expect(String(r.body.message)).toContain("GeoJSON");
    expect(String(r.body.message)).toContain("CSV");
    // A resource without a format: KUKAN's 415 gives the same answer.
    const res = kukan.resources.get(id);
    if (res) res.format = null;
    kukan.jsonFailure = 415;
    const k = await call("tag_watersheds", {
      name: "ws-csv",
      tagging: "admin-overlap",
      resource_id: id,
    });
    expect(k.body.error).toBe("not_geojson");
  });

  it("a large GeoJSON with empty geometries is tagged (the grid skips them)", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-empty-parts"));
    // Enough polygons to be put on the grid, in 830307-5 (as the large test), plus empty parts.
    const features: unknown[] = [];
    const d = 0.0004;
    for (let i = 0; i < 40; i++)
      for (let j = 0; j < 40; j++) {
        const ring: number[][] = [];
        const w = 139.152 + i * d;
        const s = 35.585 + j * d;
        for (let k = 0; k < 20; k++) ring.push([w + (d * k) / 20, s]);
        for (let k = 0; k < 20; k++) ring.push([w + d, s + (d * k) / 20]);
        for (let k = 0; k < 20; k++) ring.push([w + d - (d * k) / 20, s + d]);
        for (let k = 0; k < 20; k++) ring.push([w, s + d - (d * k) / 20]);
        ring.push(ring[0]);
        features.push({
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: [ring] },
        });
      }
    for (const geometry of [
      { type: "LineString", coordinates: [] },
      { type: "MultiLineString", coordinates: [[]] },
      { type: "Polygon", coordinates: [[]] },
      { type: "MultiPolygon", coordinates: [[]] },
      null,
    ])
      features.push({ type: "Feature", properties: {}, geometry });
    const id = await upload(
      call,
      "ws-empty-parts",
      "data",
      "d.geojson",
      JSON.stringify({ type: "FeatureCollection", features }),
    );
    const r = await call("tag_watersheds", {
      name: "ws-empty-parts",
      tagging: "admin-overlap",
      resource_id: id,
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.watershed_ids).toEqual(["830307", "830307-5"]);
    expect(r.body.simplified_m).toBeGreaterThan(0);
  });

  it("does not require the credit in the notes (it stays in extras.credit)", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", {
      ...draftInput("ws-notes"),
      notes: "相模川の流域にあるダム。注意：位置はダム堤体の中心。",
    });
    const v = await call("validate_draft", { name: "ws-notes" });
    const fields = (v.body.errors as { field: string }[]).map((e) => e.field);
    expect(fields).not.toContain("notes");
  });

  it("warns when a published dataset has the same source_url", async () => {
    kukan.addPackage({
      name: "sagami-dams-old",
      state: "active",
      extras: { source_url: "https://example.jp/dams" },
    });
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-dup"));
    const v = await call("validate_draft", { name: "ws-dup" });
    expect(JSON.stringify(v.body.warnings)).toContain("sagami-dams-old");
  });
});

describe("refusals", () => {
  it("never writes to a published dataset", async () => {
    kukan.addPackage({
      name: "ws-published",
      state: "active",
      ownerOrg: ORG.id,
    });
    const call = await connect(ALICE);
    const r = await call("create_or_update_draft", draftInput("ws-published"));
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe("published");
    for (const [tool, args] of [
      ["validate_draft", {}],
      [
        "get_upload_url",
        {
          filename: "a.geojson",
          content_type: "application/geo+json",
          role: "data",
        },
      ],
      ["complete_upload", { resource_id: "res-x" }],
      ["tag_watersheds", { tagging: "point", geojson: DAMS }],
    ] as const) {
      const x = await call(tool, { name: "ws-published", ...args });
      expect(x.body.error, tool).toBe("published");
    }
    expect(kukan.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("does not overwrite a draft that a human publishes during tag_watersheds", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-race"));
    const data = await upload(
      call,
      "ws-race",
      "data",
      "d.geojson",
      JSON.stringify(DAMS),
    );
    const pkg = kukan.packages.find((p) => p.name === "ws-race");
    // Published in the KUKAN UI while the server reads the resource.
    kukan.beforeRequest = (method, path) => {
      if (pkg && method === "GET" && path.endsWith("/json"))
        pkg.state = "active";
    };
    const r = await call("tag_watersheds", {
      name: "ws-race",
      tagging: "point",
      resource_id: data,
    });
    expect(r.body.error).toBe("published");
    expect(kukan.puts.filter((p) => p.state === "active")).toEqual([]);
    expect(pkg?.title).toBe("相模川のダム");
  });

  it("refuses resources of another draft and a role change on re-upload", async () => {
    const call = await connect(ALICE);
    await call("create_or_update_draft", draftInput("ws-a"));
    await call("create_or_update_draft", draftInput("ws-b"));
    const other = await upload(
      call,
      "ws-b",
      "data",
      "d.geojson",
      JSON.stringify(DAMS),
    );
    for (const [tool, args] of [
      ["complete_upload", {}],
      ["tag_watersheds", { tagging: "point" }],
      [
        "get_upload_url",
        {
          filename: "d.geojson",
          content_type: "application/geo+json",
          role: "data",
        },
      ],
    ] as const) {
      const x = await call(tool, { name: "ws-a", resource_id: other, ...args });
      expect(x.body.error, tool).toBe("not_in_draft");
    }
    const asRecord = await call("get_upload_url", {
      name: "ws-b",
      resource_id: other,
      filename: "p.md",
      content_type: "text/markdown",
      role: "processing_record",
    });
    expect(asRecord.body.error).toBe("role_mismatch");
  });

  it("never writes to a draft the factory did not make", async () => {
    kukan.addPackage({
      name: "ws-handmade",
      state: "draft",
      ownerOrg: ORG.id,
      creatorUserId: "user-alice",
      extras: { note: "made in the KUKAN UI" },
    });
    const call = await connect(ALICE);
    const r = await call("create_or_update_draft", draftInput("ws-handmade"));
    expect(r.body.error).toBe("not_factory_draft");
    const t = await call("tag_watersheds", {
      name: "ws-handmade",
      tagging: "point",
      geojson: DAMS,
    });
    expect(t.body.error).toBe("not_factory_draft");
    expect(kukan.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("refuses names outside ws- and server-owned extras", async () => {
    const call = await connect(ALICE);
    const bad = await call("create_or_update_draft", draftInput("sagami-dams"));
    expect(bad.body.error).toBe("bad_name");
    const input = draftInput("ws-x");
    const sneaky = await call("create_or_update_draft", {
      ...input,
      extras: { ...input.extras, watershed_ids: ["830307"] },
    });
    expect(sneaky.body.error).toBe("server_extras");
    expect(kukan.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("passes KUKAN's own refusals through (caller not an editor of the org)", async () => {
    const call = await connect(BOB);
    const r = await call("create_or_update_draft", draftInput("ws-bob"));
    expect(r.isError).toBe(true);
    expect(r.body.kukan_status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain(BOB);
  });

  it("asks for a token instead of writing anonymously", async () => {
    const call = await connect(null);
    const r = await call("create_or_update_draft", draftInput("ws-anon"));
    expect(r.body.error).toBe("no_token");
    expect(kukan.calls).toEqual([]);
  });
});

describe("KukanClient.resourceJson", () => {
  it("stops reading past the size limit, and gives up after the timeout", async () => {
    const big = new KukanClient(
      BASE,
      "t",
      async () =>
        new Response(JSON.stringify({ type: "Point", coordinates: [139, 35] })),
    );
    await expect(big.resourceJson("r", { maxBytes: 10 })).rejects.toMatchObject(
      {
        status: 413,
        code: "too_large",
      },
    );
    const slow = new KukanClient(
      BASE,
      "t",
      (_url, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          ),
        ),
    );
    await expect(
      slow.resourceJson("r", { timeoutMs: 20 }),
    ).rejects.toMatchObject({
      status: 504,
      code: "timeout",
    });
  });
});

describe("kukanConfig", () => {
  it("reads KUKAN_URL and KUKAN_ORG from the environment", () => {
    expect(kukanConfig({ KUKAN_URL: "https://kukan.test/" })).toEqual({
      baseUrl: "https://kukan.test",
      org: ORG.name,
      overlap: OVERLAP_DEFAULTS,
    });
    expect(
      kukanConfig({ KUKAN_URL: "https://kukan.test", KUKAN_ORG: "other" })?.org,
    ).toBe("other");
    expect(kukanConfig({})).toBe(null);
  });

  it("reads the overlap thresholds from the environment", () => {
    const env = { KUKAN_URL: "https://kukan.test" };
    expect(
      kukanConfig({
        ...env,
        TAG_MIN_OVERLAP_RATIO: "0.05",
        TAG_MIN_OVERLAP_M2: "0",
      })?.overlap,
    ).toEqual({ minRatio: 0.05, minM2: 0 });
    expect(() => kukanConfig({ ...env, TAG_MIN_OVERLAP_M2: "x" })).toThrow();
  });
});
