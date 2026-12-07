import {
  type Polygon,
  polygonsAreaM2,
  toShapes,
} from "@ryuiki/watershed-api/src/geo";
import { rect } from "@ryuiki/watershed-api/test/fixture";
import { describe, expect, it } from "vitest";
import { FOOTPRINT_MAX_VERTICES, footprint } from "../src/footprint";

/** A square with `per` vertices on each side (as fine as real boundaries). */
function square(w: number, s: number, d: number, per = 20): Polygon {
  const ring: [number, number][] = [];
  for (let k = 0; k < per; k++) ring.push([w + (d * k) / per, s]);
  for (let k = 0; k < per; k++) ring.push([w + d, s + (d * k) / per]);
  for (let k = 0; k < per; k++) ring.push([w + d - (d * k) / per, s + d]);
  for (let k = 0; k < per; k++) ring.push([w, s + d - (d * k) / per]);
  ring.push(ring[0]);
  return [ring];
}

/** n × n adjacent squares (like 小地域) starting at (w, s). */
function tiles(w: number, s: number, n: number, d: number) {
  const polygons: Polygon[] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) polygons.push(square(w + i * d, s + j * d, d));
  return { type: "MultiPolygon", coordinates: polygons };
}

const areaOf = (g: unknown) => polygonsAreaM2(toShapes(g).polygons);

describe("footprint", () => {
  it("passes small data through", () => {
    const g = { type: "Polygon", coordinates: [rect(139, 35, 139.1, 35.1)] };
    const f = footprint(g);
    expect(f.cellM).toBe(0);
    expect(f.geojson).toBe(g);
  });

  it("bounds many adjacent polygons, merging them and keeping the area", () => {
    const g = tiles(139.15, 35.58, 50, 0.001); // 2,500 squares, 200,000 vertices
    const f = footprint(g);
    expect(f.sourceVertices).toBe(2_500 * 81);
    expect(f.vertices).toBeLessThanOrEqual(FOOTPRINT_MAX_VERTICES);
    expect(f.hasPolygons).toBe(true);
    // Adjacent squares become one rectangle.
    expect(toShapes(f.geojson).polygons).toHaveLength(1);
    expect(areaOf(f.geojson) / areaOf(g)).toBeCloseTo(1, 1);
  });

  it("keeps holes out and marks polygons smaller than a cell", () => {
    const outer = square(139.1, 35.5, 0.1, 6_000)[0];
    const hole = square(139.13, 35.53, 0.04, 10)[0].reverse();
    const far = rect(139.3, 35.5, 139.30001, 35.50001); // ~1 m
    const g = {
      type: "MultiPolygon",
      coordinates: [[outer, hole], [far]],
    };
    const f = footprint(g);
    expect(f.cellM).toBeGreaterThan(0);
    const shapes = toShapes(f.geojson);
    const area = polygonsAreaM2(shapes.polygons);
    const expected = areaOf({ type: "Polygon", coordinates: [outer, hole] });
    expect(area / expected).toBeGreaterThan(0.97);
    expect(area / expected).toBeLessThan(1.05);
    // The tiny polygon is still there, as one cell near 139.3.
    expect(
      shapes.polygons.some(([r]) =>
        r.some(([x]) => Math.abs(x - 139.3) < 0.01),
      ),
    ).toBe(true);
  });

  it("reads single geometries with 200k parts", () => {
    const pts: [number, number][] = [];
    for (let i = 0; i < 200_000; i++)
      pts.push([
        139.1 + (i % 500) * 0.0002,
        35.5 + Math.floor(i / 500) * 0.0002,
      ]);
    const mp = footprint({ type: "MultiPoint", coordinates: pts });
    expect(mp.vertices).toBeLessThanOrEqual(FOOTPRINT_MAX_VERTICES);
    const polys = pts.map(([x, y]) => [rect(x, y, x + 0.0001, y + 0.0001)]);
    const mpoly = footprint({ type: "MultiPolygon", coordinates: polys });
    expect(mpoly.vertices).toBeLessThanOrEqual(FOOTPRINT_MAX_VERTICES);
    expect(mpoly.hasPolygons).toBe(true);
  });

  it("keeps a thin strip where it is, and closes open rings", () => {
    // An L of 10 km arms, 1 m wide, with fine edges: no cell centre inside.
    const arm = 0.1;
    const wd = 0.00001;
    const ring: [number, number][] = [];
    const along = (a: [number, number], b: [number, number]) => {
      for (let k = 0; k < 5_000; k++)
        ring.push([
          a[0] + ((b[0] - a[0]) * k) / 5_000,
          a[1] + ((b[1] - a[1]) * k) / 5_000,
        ]);
    };
    along([139, 35], [139 + arm, 35]);
    along([139 + arm, 35], [139 + arm, 35 + wd]);
    along([139 + arm, 35 + wd], [139 + wd, 35 + wd]);
    along([139 + wd, 35 + wd], [139 + wd, 35 + arm]);
    along([139 + wd, 35 + arm], [139, 35 + arm]);
    along([139, 35 + arm], [139, 35]);
    ring.push(ring[0]);
    const f = footprint({ type: "Polygon", coordinates: [ring] });
    const cells = toShapes(f.geojson).polygons;
    expect(cells.length).toBeGreaterThan(0);
    // Every cell lies on the strip (near x = 139 or y = 35), none at the box centre.
    for (const [[[x, y]]] of cells)
      expect(Math.min(Math.abs(x - 139), Math.abs(y - 35))).toBeLessThan(0.002);

    // The same big square, ring closed or not: the same area.
    const closed = square(139.1, 35.5, 0.05, 6_000)[0];
    const open = closed.slice(0, -1);
    const a = areaOf(
      footprint({ type: "Polygon", coordinates: [closed] }).geojson,
    );
    const b = areaOf(
      footprint({ type: "Polygon", coordinates: [open] }).geojson,
    );
    expect(b / a).toBeCloseTo(1, 3);
  });

  it("simplifies long lines and turns short ones into points", () => {
    const lines: [number, number][][] = [];
    for (let l = 0; l < 30; l++) {
      const line: [number, number][] = [];
      for (let k = 0; k < 1_000; k++)
        line.push([139 + k * 0.0001, 35 + l * 0.001]);
      lines.push(line);
    }
    lines.push([
      [139.5, 35.5],
      [139.50001, 35.50001],
    ]);
    const f = footprint({ type: "MultiLineString", coordinates: lines });
    const s = toShapes(f.geojson);
    expect(f.vertices).toBeLessThanOrEqual(FOOTPRINT_MAX_VERTICES);
    expect(s.lines).toHaveLength(30);
    expect(s.lines[0].length).toBeLessThan(10); // straight: its ends
    expect(s.points).toHaveLength(1);
  });

  it("refuses coordinates that are not longitude/latitude", () => {
    expect(() =>
      footprint({ type: "Point", coordinates: [-12345.6, 45678.9] }),
    ).toThrow(/WGS84/);
  });

  it("thins dense points to the grid", () => {
    const coordinates: [number, number][] = [];
    for (let i = 0; i < 100_000; i++)
      coordinates.push([
        139.1 + (i % 400) * 0.0001,
        35.5 + Math.floor(i / 400) * 0.0001,
      ]);
    const f = footprint({ type: "MultiPoint", coordinates });
    expect(f.vertices).toBeLessThanOrEqual(FOOTPRINT_MAX_VERTICES);
    expect(f.hasPolygons).toBe(false);
  });
});
