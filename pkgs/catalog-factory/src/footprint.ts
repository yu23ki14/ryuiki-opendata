/**
 * A bounded stand-in for the data tag_watersheds is given: however large the
 * GeoJSON (KUKAN serves resources up to 32 MB), the watershed queries see at
 * most `maxVertices` vertices, so a call ends within the function's time and
 * memory. Small data is passed through unchanged (`cellM: 0`).
 *
 * Larger data is laid on a grid of `cellM` metres, coarsened until it fits:
 *
 * - polygons are rasterized (a cell is in when its centre is, by the even–odd
 *   rule, so holes stay out; a polygon too small to hold a centre marks the
 *   cell of its box centre) and the cells written back as disjoint rectangles,
 *   runs along each row merged with identical runs below. Areas stay right to
 *   about a cell, and adjacent polygons (小地域, 市町村) become one shape;
 * - lines are simplified (Douglas–Peucker) to the cell size; a line shorter
 *   than a cell becomes a point;
 * - points are snapped to the cell centres, duplicates dropped.
 */

import {
  type BBox,
  GeometryError,
  metresPerDegree,
  type Polygon,
  type Pos,
  pointsBBox,
  type Shapes,
  shapesBBox,
  toShapes,
} from "@ryuiki/watershed-api/src/geo";
import { simplifyRing } from "@ryuiki/watershed-api/src/service";

/** Vertices the watershed queries are given at most. */
export const FOOTPRINT_MAX_VERTICES = 20_000;
/** The finest grid tried (the source DEM is ~30 m). */
const MIN_CELL_M = 10;
/** Cells per side of the grid at most (memory: a byte per cell). */
const MAX_CELLS_PER_SIDE = 2_048;
const MAX_ROUNDS = 20;

export type Footprint = {
  /** The data to query with: the input itself, or a GeoJSON GeometryCollection. */
  geojson: Record<string, unknown>;
  /** Grid cell size in metres; 0 when the data is used as given. */
  cellM: number;
  vertices: number;
  sourceVertices: number;
  /** Whether the input has polygons (areas), not only points and lines. */
  hasPolygons: boolean;
};

const count = (s: Shapes) =>
  s.points.length +
  s.lines.reduce((n, l) => n + l.length, 0) +
  s.polygons.reduce((n, p) => n + p.reduce((m, r) => m + r.length, 0), 0);

function asGeoJSON(s: Shapes): Record<string, unknown> {
  const geometries: Record<string, unknown>[] = [];
  if (s.points.length)
    geometries.push({ type: "MultiPoint", coordinates: s.points });
  if (s.lines.length)
    geometries.push({ type: "MultiLineString", coordinates: s.lines });
  if (s.polygons.length)
    geometries.push({ type: "MultiPolygon", coordinates: s.polygons });
  return { type: "GeometryCollection", geometries };
}

/** The grid: cell (i, j) spans [x0 + i·dx, x0 + (i+1)·dx] × [y0 + j·dy, …]. */
type Grid = {
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  nx: number;
  ny: number;
};

function gridOver(b: BBox, cellM: number): Grid {
  const { kx, ky } = metresPerDegree((b[1] + b[3]) / 2);
  const dx = cellM / kx;
  const dy = cellM / ky;
  return {
    x0: b[0],
    y0: b[1],
    dx,
    dy,
    nx: Math.max(1, Math.ceil((b[2] - b[0]) / dx) + 1),
    ny: Math.max(1, Math.ceil((b[3] - b[1]) / dy) + 1),
  };
}

/** Marks the cells whose centres lie in `polygon` (even–odd over all its rings). */
function fill(g: Grid, cells: Uint8Array, polygon: Polygon) {
  const [, s, , n] = pointsBBox(polygon.flat());
  const j0 = Math.max(0, Math.ceil((s - g.y0) / g.dy - 0.5));
  const j1 = Math.min(g.ny - 1, Math.floor((n - g.y0) / g.dy - 0.5));
  let any = false;
  if (j1 >= j0) {
    const crossings: number[][] = Array.from({ length: j1 - j0 + 1 }, () => []);
    for (const ring of polygon)
      for (let k = 1; k <= ring.length; k++) {
        // k === ring.length: the closing edge, for rings left open.
        const [ax, ay] = ring[k - 1];
        const [bx, by] = ring[k % ring.length];
        if (ay === by) continue;
        const lo = Math.min(ay, by);
        const hi = Math.max(ay, by);
        // Rows whose centre y is in [lo, hi).
        const from = Math.max(j0, Math.ceil((lo - g.y0) / g.dy - 0.5));
        for (let j = from; j <= j1; j++) {
          const y = g.y0 + (j + 0.5) * g.dy;
          if (y >= hi) break;
          crossings[j - j0].push(ax + ((y - ay) * (bx - ax)) / (by - ay));
        }
      }
    crossings.forEach((xs, r) => {
      xs.sort((a, b) => a - b);
      const row = (j0 + r) * g.nx;
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - g.x0) / g.dx - 0.5));
        const i1 = Math.min(
          g.nx - 1,
          Math.floor((xs[k + 1] - g.x0) / g.dx - 0.5),
        );
        for (let i = i0; i <= i1; i++) {
          cells[row + i] = 1;
          any = true;
        }
      }
    });
  }
  if (!any)
    // Narrower than a cell (small, or a thin strip): the cells of its outline,
    // so it stays where it is.
    for (const [x, y] of polygon[0] ?? []) cells[cellIndex(g, x, y)] = 1;
}

function cellIndex(g: Grid, x: number, y: number): number {
  const i = Math.min(g.nx - 1, Math.max(0, Math.floor((x - g.x0) / g.dx)));
  const j = Math.min(g.ny - 1, Math.max(0, Math.floor((y - g.y0) / g.dy)));
  return j * g.nx + i;
}

/** The marked cells as disjoint rectangles: row runs, merged with the same run in the rows below. */
function rectangles(g: Grid, cells: Uint8Array): Polygon[] {
  const out: Polygon[] = [];
  let open = new Map<string, { i0: number; i1: number; j0: number }>();
  const close = (r: { i0: number; i1: number; j0: number }, j1: number) => {
    const w = g.x0 + r.i0 * g.dx;
    const e = g.x0 + (r.i1 + 1) * g.dx;
    const s = g.y0 + r.j0 * g.dy;
    const n = g.y0 + (j1 + 1) * g.dy;
    out.push([
      [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
        [w, s],
      ],
    ]);
  };
  for (let j = 0; j < g.ny; j++) {
    const next = new Map<string, { i0: number; i1: number; j0: number }>();
    const row = j * g.nx;
    for (let i = 0; i < g.nx; i++) {
      if (!cells[row + i]) continue;
      const i0 = i;
      while (i + 1 < g.nx && cells[row + i + 1]) i++;
      const key = `${i0}:${i}`;
      const prev = open.get(key);
      if (prev) open.delete(key);
      next.set(key, prev ?? { i0, i1: i, j0: j });
    }
    for (const r of open.values()) close(r, j - 1);
    open = next;
  }
  for (const r of open.values()) close(r, g.ny - 1);
  return out;
}

function reduce(s: Shapes, b: BBox, cellM: number): Shapes {
  const g = gridOver(b, cellM);
  const { kx, ky } = metresPerDegree((b[1] + b[3]) / 2);
  const cellOf = ([x, y]: Pos): Pos => [
    g.x0 + (Math.floor((x - g.x0) / g.dx) + 0.5) * g.dx,
    g.y0 + (Math.floor((y - g.y0) / g.dy) + 0.5) * g.dy,
  ];
  const points = new Map<string, Pos>();
  const addPoint = (p: Pos) => {
    const c = cellOf(p);
    points.set(`${c[0]},${c[1]}`, c);
  };
  for (const p of s.points) addPoint(p);
  const lines: Pos[][] = [];
  for (const line of s.lines) {
    const [w, south, e, n] = pointsBBox(line);
    if ((e - w) * kx <= cellM && (n - south) * ky <= cellM) addPoint(line[0]);
    else lines.push(simplifyRing(line, cellM));
  }
  const cells = new Uint8Array(g.nx * g.ny);
  for (const polygon of s.polygons) fill(g, cells, polygon);
  return {
    points: [...points.values()],
    lines,
    polygons: s.polygons.length ? rectangles(g, cells) : [],
  };
}

/** The data as at most `maxVertices` vertices (see the module comment). */
export function footprint(
  input: unknown,
  maxVertices = FOOTPRINT_MAX_VERTICES,
): Footprint {
  const shapes = toShapes(input);
  const [w, s, e, n] = shapesBBox(shapes);
  if (w < -180 || e > 180 || s < -90 || n > 90)
    throw new GeometryError(
      "座標が経度・緯度の範囲を超えている。平面直角座標など投影した座標なら、WGS84（経度・緯度）に変換する",
    );
  const sourceVertices = count(shapes);
  const hasPolygons = shapes.polygons.length > 0;
  if (sourceVertices <= maxVertices)
    return {
      geojson: input as Record<string, unknown>,
      cellM: 0,
      vertices: sourceVertices,
      sourceVertices,
      hasPolygons,
    };
  const b: BBox = [w, s, e, n];
  const { kx, ky } = metresPerDegree((b[1] + b[3]) / 2);
  const sideM = Math.max((b[2] - b[0]) * kx, (b[3] - b[1]) * ky);
  let cellM = Math.max(MIN_CELL_M, sideM / MAX_CELLS_PER_SIDE);
  let reduced = reduce(shapes, b, cellM);
  for (let i = 0; count(reduced) > maxVertices && i < MAX_ROUNDS; i++) {
    cellM *= 2;
    reduced = reduce(shapes, b, cellM);
  }
  return {
    geojson: asGeoJSON(reduced),
    cellM: Math.round(cellM),
    vertices: count(reduced),
    sourceVertices,
    hasPolygons,
  };
}
