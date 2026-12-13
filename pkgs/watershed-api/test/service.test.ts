import { describe, expect, it } from "vitest";
import {
  pointInPolygon,
  segmentDistanceM,
  shapesIntersectPolygon,
  toShapes,
} from "../src/geo";
import { OVERLAPS_MAX_VERTICES, simplifyMulti } from "../src/service";
import { buildIndex, parseCsv } from "../src/watershedIndex";
import { fixtureService, RETIRED_CSV, rect } from "./fixture";

const service = fixtureService();
const ENVELOPE_KEYS = [
  "id_version",
  "id_status",
  "source_version",
  "credit",
  "license",
];

describe("index", () => {
  it("parses quoted CSV", () => {
    expect(parseCsv('a,b\n"x,1","y""z"\n')).toEqual([{ a: "x,1", b: 'y"z' }]);
  });

  it("rejects an unknown parent", () => {
    const csv =
      "watershed_id,parent_id,level,name,kind,pfafstetter,area_km2,outlet_lon,outlet_lat,source_version,generated_at,id_status\n1-1,1,2,a,basin,1,1,0,0,v,d,provisional\n";
    expect(() => buildIndex(csv)).toThrow(/unknown parent/);
  });

  it("loads every published row", () => {
    expect(service.index.rows.length).toBeGreaterThan(20_000);
  });
});

describe("get", () => {
  it("returns 830307 with children, catalog tags and credit", () => {
    const { status, body } = service.get("830307");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      id: "830307",
      name: "相模川",
      level: 1,
      kind: "basin",
      parent_id: null,
      ancestors: [],
      catalog_tags: ["830307"],
      id_version: "v0",
      id_status: "provisional",
      license: "CC BY 4.0",
    });
    expect(body.credit).toContain("J-FlwDir");
    const children = body.children as { id: string; parent_id: string }[];
    expect(children.map((c) => c.id)).toContain("830307-2");
    expect(children.every((c) => c.parent_id === "830307")).toBe(true);
  });

  it("returns ancestors level 1 first and catalog tags", () => {
    const { body } = service.get("830307-25");
    expect(body).toMatchObject({
      name: "中津川",
      level: 3,
      pfafstetter: "25",
      parent_id: "830307-2",
      ancestors: [
        { id: "830307", name: "相模川", level: 1 },
        { id: "830307-2", name: "中津川", level: 2 },
      ],
      children: [],
      catalog_tags: ["830307", "830307-2", "830307-25"],
      area_km2: 25.914,
      outlet: { lon: 139.228194, lat: 35.530139 },
    });
  });

  it("404 for an unknown id, 410 for a retired one", () => {
    expect(service.get("999999")).toMatchObject({
      status: 404,
      body: { error: "not_found", id_version: "v0" },
    });
    expect(service.get("0000001")).toMatchObject({
      status: 410,
      body: {
        error: "retired",
        id: "0000001",
        retired_at: "2026-12-01",
        license: "CC BY 4.0",
      },
    });
  });
});

describe("search", () => {
  it("tells the many 境川 apart by ancestors and outlet", () => {
    const { status, body } = service.search({ q: "境川" });
    expect(status).toBe(200);
    const results = body.results as {
      id: string;
      name: string;
      match: string;
      level: number;
      ancestors: { id: string }[];
      outlet: unknown;
    }[];
    expect(body.total as number).toBeGreaterThan(5);
    const exact = results.filter((r) => r.match === "exact");
    expect(exact.length).toBeGreaterThan(5);
    expect(exact.every((r) => r.name === "境川" && r.outlet)).toBe(true);
    // level-1 systems first, then deeper units with their ancestors
    expect(exact[0].level).toBe(1);
    expect(exact.map((r) => r.id)).toContain("140013");
    const deep = exact.find((r) => r.level > 1);
    expect(deep?.ancestors.length).toBe((deep?.level ?? 1) - 1);
  });

  it("filters by level and kind and limits", () => {
    const { body } = service.search({ q: "境川", level: 1, limit: 2 });
    const results = body.results as { level: number }[];
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.level === 1)).toBe(true);
    expect(service.search({ q: "境川", kind: "island" }).body.total).toBe(0);
  });

  it("400 on bad arguments", () => {
    expect(service.search({ q: "" }).status).toBe(400);
    expect(service.search({ q: "境川", level: 7 }).status).toBe(400);
    expect(service.search({ q: "境川", kind: "lake" }).status).toBe(400);
    expect(service.search({ q: "境川", limit: 0 }).status).toBe(400);
  });
});

describe("locate", () => {
  it("相模湖 → 相模川 and its deeper units", async () => {
    const { status, body } = await service.locate(35.61, 139.19);
    expect(status).toBe(200);
    expect((body.watersheds as { id: string }[]).map((w) => w.id)).toEqual([
      "830307",
      "830307-5",
      "830307-52",
    ]);
    expect(body.catalog_tags).toEqual(["830307", "830307-5", "830307-52"]);
    expect(body.near_boundary).toBe(false);
    expect(body.nearest).toBeNull();
    for (const k of ENVELOPE_KEYS) expect(body[k]).toBeTruthy();
  });

  it("flags a point within 30 m of a boundary", async () => {
    // 830307-52's west edge is at lon 139.17; 20 m east of it.
    const { body } = await service.locate(35.615, 139.17 + 20 / 90_600);
    expect(body.near_boundary).toBe(true);
    expect(body.boundary_distance_m as number).toBeLessThanOrEqual(30);
  });

  it("sea → empty list and the nearest watershed", async () => {
    const { status, body } = await service.locate(35.25, 139.4);
    expect(status).toBe(200);
    expect(body.watersheds).toEqual([]);
    expect(body.catalog_tags).toEqual([]);
    const nearest = body.nearest as {
      watershed: { id: string };
      distance_m: number;
    };
    expect(nearest.watershed.id).toBe("140013");
    // corner (139.45, 35.30): ≈ 4.5 km east, 5.6 km north
    expect(nearest.distance_m).toBeGreaterThan(6_500);
    expect(nearest.distance_m).toBeLessThan(7_800);
  });

  it("500 data_mismatch when the tiles carry IDs the index lacks (an older release)", async () => {
    const stale = fixtureService(RETIRED_CSV, [
      { id: "n35e139-002", level: 1, ring: rect(139.1, 35.55, 139.3, 35.68) },
    ]);
    expect(await stale.locate(35.61, 139.19)).toMatchObject({
      status: 500,
      body: { error: "data_mismatch", ids: ["n35e139-002"] },
    });
    expect((await stale.locate(35.5, 139.2)).body.error).toBe("data_mismatch");
  });

  it("400 on bad coordinates", async () => {
    expect((await service.locate(Number.NaN, 139)).status).toBe(400);
    expect((await service.locate(35, 200)).status).toBe(400);
  });
});

describe("intersect", () => {
  it("a line across two systems at level 1", async () => {
    const line = {
      type: "LineString",
      coordinates: [
        [139.2, 35.6],
        [139.48, 35.35],
      ],
    };
    const { status, body } = await service.intersect(line, 1);
    expect(status).toBe(200);
    expect((body.watersheds as { id: string }[]).map((w) => w.id)).toEqual([
      "140013",
      "830307",
    ]);
    expect(body.catalog_tags).toEqual(["140013", "830307"]);
  });

  it("a polygon inside one unit at level 3, as a FeatureCollection", async () => {
    const fc = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "Polygon",
            coordinates: [rect(139.18, 35.61, 139.19, 35.62)],
          },
        },
      ],
    };
    const { body } = await service.intersect(fc, 3);
    expect((body.watersheds as { id: string }[]).map((w) => w.id)).toEqual([
      "830307-52",
    ]);
    expect(body.catalog_tags).toEqual(["830307", "830307-5", "830307-52"]);
  });

  it("413 when too large, 400 on bad input", async () => {
    const big = { type: "Polygon", coordinates: [rect(130, 31, 142, 43)] };
    expect((await service.intersect(big, 1)).status).toBe(413);
    expect((await service.intersect({ type: "Nope" }, 1)).status).toBe(400);
    expect(
      (await service.intersect({ type: "Point", coordinates: [139, 35] }, 9))
        .status,
    ).toBe(400);
  });
});

describe("overlaps", () => {
  type Body = {
    data_m2: number;
    overlaps: { id: string; overlap_m2: number }[];
    touched: string[];
  };
  const m2Of = (b: Body, id: string) =>
    b.overlaps.find((o) => o.id === id)?.overlap_m2 ?? 0;

  it("measures the shared area per unit; a boundary sliver holds next to none", async () => {
    // In 830307-5, its west edge ~9 m over 830307-4's east edge (lon 139.15).
    const poly = {
      type: "Polygon",
      coordinates: [rect(139.1499, 35.59, 139.2, 35.62)],
    };
    const { status, body } = await service.overlaps(poly, 2);
    expect(status).toBe(200);
    const b = body as Body;
    // ~4.5 km × 3.3 km
    expect(b.data_m2).toBeGreaterThan(14e6);
    expect(b.data_m2).toBeLessThan(16e6);
    expect(m2Of(b, "830307-5") / b.data_m2).toBeGreaterThan(0.99);
    // intersect counts the neighbour; the area it shares is a sliver.
    const hit = await service.intersect(poly, 2);
    expect((hit.body.watersheds as { id: string }[]).map((w) => w.id)).toEqual([
      "830307-4",
      "830307-5",
    ]);
    expect(m2Of(b, "830307-4")).toBeGreaterThan(0);
    expect(m2Of(b, "830307-4") / b.data_m2).toBeLessThan(0.01);
    expect(b.touched).toEqual([]);
  });

  it("counts the area once across tile buffers, and lists units points touch", async () => {
    // Spans several z12 tiles of 830307-5.
    const poly = {
      type: "Polygon",
      coordinates: [rect(139.16, 35.585, 139.24, 35.645)],
    };
    const b = (await service.overlaps(poly, 2)).body as Body;
    expect(m2Of(b, "830307-5") / b.data_m2).toBeCloseTo(1, 2);
    const pts = {
      type: "MultiPoint",
      coordinates: [
        [139.19, 35.61],
        [139.12, 35.6],
      ],
    };
    const p = (await service.overlaps(pts, 2)).body as Body;
    expect(p.data_m2).toBe(0);
    expect(p.overlaps).toEqual([]);
    expect(p.touched).toEqual(["830307-4", "830307-5"]);
  });

  it("refuses like intersect", async () => {
    const big = { type: "Polygon", coordinates: [rect(130, 31, 142, 43)] };
    expect((await service.overlaps(big, 1)).status).toBe(413);
    expect((await service.overlaps({ type: "Nope" }, 1)).status).toBe(400);
  });

  it("413 too_complex past the vertex cap; never throws on odd polygons", async () => {
    const n = OVERLAPS_MAX_VERTICES + 10;
    const ring = Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return [139.19 + 0.005 * Math.cos(a), 35.61 + 0.005 * Math.sin(a)];
    });
    ring.push(ring[0]);
    const big = await service.overlaps(
      { type: "Polygon", coordinates: [ring] },
      2,
    );
    expect(big.status).toBe(413);
    expect(big.body.error).toBe("too_complex");
    // A bow-tie and a two-point ring: an answer (200 or 400), not an exception.
    for (const coordinates of [
      [
        [
          [139.18, 35.6],
          [139.2, 35.62],
          [139.2, 35.6],
          [139.18, 35.62],
          [139.18, 35.6],
        ],
      ],
      [
        [
          [139.18, 35.6],
          [139.2, 35.62],
        ],
      ],
    ]) {
      const r = await service.overlaps({ type: "Polygon", coordinates }, 2);
      expect([200, 400]).toContain(r.status);
    }
  });
});

describe("geometry", () => {
  it("stitches a watershed from tiles", async () => {
    const { status, body } = await service.geometry("830307-5");
    expect(status).toBe(200);
    expect(body.type).toBe("Feature");
    const [w, s, e, n] = body.bbox as number[];
    expect(w).toBeCloseTo(139.15, 3);
    expect(s).toBeCloseTo(35.58, 3);
    expect(e).toBeCloseTo(139.25, 3);
    expect(n).toBeCloseTo(35.65, 3);
    const geom = body.geometry as { type: string; coordinates: number[][][][] };
    expect(geom.type).toBe("MultiPolygon");
    expect(geom.coordinates).toHaveLength(1);
    expect(body.license).toBe("CC BY 4.0");
  });

  it("404 / 410 / 400", async () => {
    expect((await service.geometry("999999")).status).toBe(404);
    expect((await service.geometry("0000001")).status).toBe(410);
    expect((await service.geometry("830307", -1)).status).toBe(400);
  });
});

describe("geo", () => {
  const square = [rect(0, 0, 1, 1)];
  it("point in polygon with holes", () => {
    expect(pointInPolygon([0.5, 0.5], square)).toBe(true);
    expect(
      pointInPolygon([0.5, 0.5], [rect(0, 0, 1, 1), rect(0.4, 0.4, 0.6, 0.6)]),
    ).toBe(false);
  });
  it("distance in metres", () => {
    expect(segmentDistanceM([0, 0.001], [-1, 0], [1, 0])).toBeCloseTo(
      111.32,
      1,
    );
  });
  it("toShapes drops empty parts, which carry no location", () => {
    const s = toShapes({
      type: "GeometryCollection",
      geometries: [
        { type: "LineString", coordinates: [] },
        {
          type: "MultiLineString",
          coordinates: [
            [],
            [
              [0, 0],
              [1, 1],
            ],
          ],
        },
        { type: "Polygon", coordinates: [[]] },
        { type: "Polygon", coordinates: [] },
        { type: "MultiPolygon", coordinates: [[], [rect(0, 0, 1, 1), []]] },
      ],
    });
    expect(s.lines).toEqual([
      [
        [0, 0],
        [1, 1],
      ],
    ]);
    expect(s.polygons).toEqual([[rect(0, 0, 1, 1)]]);
    expect(() => toShapes({ type: "LineString", coordinates: [] })).toThrow(
      "no geometry",
    );
  });
  it("shape intersection", () => {
    expect(
      shapesIntersectPolygon(
        toShapes({ type: "Point", coordinates: [2, 2] }),
        square,
      ),
    ).toBe(false);
    expect(
      shapesIntersectPolygon(
        toShapes({
          type: "LineString",
          coordinates: [
            [-1, 0.5],
            [2, 0.5],
          ],
        }),
        square,
      ),
    ).toBe(true);
    // polygon containing the square
    expect(
      shapesIntersectPolygon(
        toShapes({ type: "Polygon", coordinates: [rect(-1, -1, 2, 2)] }),
        square,
      ),
    ).toBe(true);
  });
  it("simplify keeps the outline", () => {
    const ring = rect(0, 0, 0.01, 0.01);
    ring.splice(1, 0, [0.005, 0.000001]);
    const [[out]] = simplifyMulti([[ring]], 1);
    expect(out).toHaveLength(5);
  });
});
