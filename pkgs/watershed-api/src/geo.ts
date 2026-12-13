/** Small planar geometry on lon/lat, enough for point-in-polygon, distances and intersection tests. */

import type { GeoJSON as GeoJSONObject, Geometry, Position } from "geojson";

export type Pos = [number, number];
export type Ring = Pos[];
/** Outer ring first, then holes. */
export type Polygon = Ring[];
export type BBox = [number, number, number, number];

/** Metres per degree of lon / lat near `lat` (equirectangular; fine for tens of km). */
export function metresPerDegree(lat: number): { kx: number; ky: number } {
  const ky = 111_320;
  return { kx: ky * Math.cos((lat * Math.PI) / 180), ky };
}

function pointInRing([x, y]: Pos, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

export function pointInPolygon(pt: Pos, polygon: Polygon): boolean {
  const [outer, ...holes] = polygon;
  if (!outer || !pointInRing(pt, outer)) return false;
  return !holes.some((h) => pointInRing(pt, h));
}

/** Distance in metres from `p` to segment `a`–`b`. */
export function segmentDistanceM(p: Pos, a: Pos, b: Pos): number {
  const { kx, ky } = metresPerDegree(p[1]);
  const ax = (a[0] - p[0]) * kx;
  const ay = (a[1] - p[1]) * ky;
  const bx = (b[0] - p[0]) * kx;
  const by = (b[1] - p[1]) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t =
    len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

function orient(a: Pos, b: Pos, c: Pos): number {
  return Math.sign(
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
  );
}

function onSegment(a: Pos, b: Pos, p: Pos): boolean {
  return (
    Math.min(a[0], b[0]) <= p[0] &&
    p[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= p[1] &&
    p[1] <= Math.max(a[1], b[1])
  );
}

function segmentsIntersect(a: Pos, b: Pos, c: Pos, d: Pos): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  if (o1 !== o2 && o3 !== o4) return true;
  return (
    (o1 === 0 && onSegment(a, b, c)) ||
    (o2 === 0 && onSegment(a, b, d)) ||
    (o3 === 0 && onSegment(c, d, a)) ||
    (o4 === 0 && onSegment(c, d, b))
  );
}

/** Every segment of a line or ring. */
function* segments(line: Pos[]): Generator<[Pos, Pos]> {
  for (let i = 1; i < line.length; i++) yield [line[i - 1], line[i]];
}

/** A GeoJSON input reduced to points, lines and polygons. */
export type Shapes = { points: Pos[]; lines: Pos[][]; polygons: Polygon[] };

export class GeometryError extends Error {}

function pos(p: Position): Pos {
  const [x, y] = p;
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new GeometryError("coordinates must be numbers");
  return [x, y];
}

/** A polygon's non-empty rings, or null when its outer ring is empty. */
function polygonOf(rings: Position[][]): Polygon | null {
  const out = rings.filter((r) => r.length > 0).map((r) => r.map(pos));
  return rings[0]?.length ? out : null;
}

/**
 * Points, lines and polygons of a GeoJSON Geometry, Feature or
 * FeatureCollection. Empty parts (a LineString or ring with no positions, a
 * Polygon with an empty outer ring) carry no location and are dropped.
 */
export function toShapes(input: unknown): Shapes {
  const out: Shapes = { points: [], lines: [], polygons: [] };
  const add = (g: Geometry | null) => {
    if (!g) return;
    switch (g.type) {
      case "Point":
        out.points.push(pos(g.coordinates));
        return;
      // Loops, not push(...xs): spreading 100k+ parts overflows the call stack.
      case "MultiPoint":
        for (const c of g.coordinates) out.points.push(pos(c));
        return;
      case "LineString":
        if (g.coordinates.length) out.lines.push(g.coordinates.map(pos));
        return;
      case "MultiLineString":
        for (const l of g.coordinates) if (l.length) out.lines.push(l.map(pos));
        return;
      case "Polygon": {
        const p = polygonOf(g.coordinates);
        if (p) out.polygons.push(p);
        return;
      }
      case "MultiPolygon":
        for (const rings of g.coordinates) {
          const p = polygonOf(rings);
          if (p) out.polygons.push(p);
        }
        return;
      case "GeometryCollection":
        g.geometries.forEach(add);
        return;
      default:
        throw new GeometryError(
          `unsupported geometry type ${(g as { type: unknown }).type}`,
        );
    }
  };
  const visit = (o: GeoJSONObject) => {
    if (o.type === "FeatureCollection") o.features.forEach(visit);
    else if (o.type === "Feature") add(o.geometry);
    else add(o);
  };
  if (!input || typeof input !== "object" || !("type" in input))
    throw new GeometryError("expected a GeoJSON object");
  try {
    visit(input as GeoJSONObject);
  } catch (e) {
    if (e instanceof GeometryError) throw e;
    throw new GeometryError("malformed GeoJSON");
  }
  if (!out.points.length && !out.lines.length && !out.polygons.length)
    throw new GeometryError("the GeoJSON has no geometry");
  return out;
}

/** The box of a set of points (an empty set gives an inverted box). */
export function pointsBBox(points: Iterable<Pos>): BBox {
  const b: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    b[0] = Math.min(b[0], x);
    b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x);
    b[3] = Math.max(b[3], y);
  }
  return b;
}

export function polygonsBBox(polygons: Polygon[]): BBox {
  return pointsBBox(polygons.flat(2));
}

export function unionBBox(a: BBox, b: BBox): BBox {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}

export function intersectBBox(a: BBox, b: BBox): BBox {
  return [
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ];
}

export function bboxesOverlap(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

export function shapesBBox(s: Shapes): BBox {
  return pointsBBox([...s.points, ...s.lines.flat(), ...s.polygons.flat(2)]);
}

/** Shapes with their boxes, so a query can skip the ones far from a polygon. */
export type ShapeIndex = {
  points: Pos[];
  lines: { line: Pos[]; bbox: BBox }[];
  polygons: { polygon: Polygon; bbox: BBox }[];
};

export function indexShapes(s: Shapes): ShapeIndex {
  return {
    points: s.points,
    lines: s.lines.map((line) => ({ line, bbox: pointsBBox(line) })),
    polygons: s.polygons.map((polygon) => ({
      polygon,
      bbox: polygonsBBox([polygon]),
    })),
  };
}

/** The indexed shapes that may touch box `b`. */
export function shapesNear(ix: ShapeIndex, b: BBox): Shapes {
  return {
    points: ix.points.filter(
      ([x, y]) => b[0] <= x && x <= b[2] && b[1] <= y && y <= b[3],
    ),
    lines: ix.lines.filter((l) => bboxesOverlap(l.bbox, b)).map((l) => l.line),
    polygons: ix.polygons
      .filter((p) => bboxesOverlap(p.bbox, b))
      .map((p) => p.polygon),
  };
}

/** Whether any of `shapes` touches `polygon`. */
export function shapesIntersectPolygon(
  shapes: Shapes,
  polygon: Polygon,
): boolean {
  if (shapes.points.some((p) => pointInPolygon(p, polygon))) return true;
  const crosses = (line: Pos[]) => {
    for (const [a, b] of segments(line))
      for (const ring of polygon)
        for (const [c, d] of segments(ring))
          if (segmentsIntersect(a, b, c, d)) return true;
    return false;
  };
  for (const line of shapes.lines) {
    if (line.some((p) => pointInPolygon(p, polygon)) || crosses(line))
      return true;
  }
  for (const poly of shapes.polygons) {
    const outer = poly[0];
    if (!outer) continue;
    if (outer.some((p) => pointInPolygon(p, polygon))) return true;
    if (polygon[0]?.some((p) => pointInPolygon(p, poly))) return true;
    if (poly.some(crosses)) return true;
  }
  return false;
}

/** Closed rectangle ring (lon/lat). */
export function rectRing(w: number, s: number, e: number, n: number): Ring {
  return [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];
}

/** Area in m² of lon/lat polygons, holes subtracted (equirectangular at each ring's mean latitude; fine for tens of km). */
export function polygonsAreaM2(polygons: Polygon[]): number {
  const ringM2 = (ring: Ring) => {
    if (ring.length < 3) return 0;
    const lat = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
    const { kx, ky } = metresPerDegree(lat);
    let a = 0;
    for (const [p, q] of segments([...ring, ring[0]]))
      a += p[0] * q[1] - q[0] * p[1];
    return (Math.abs(a) / 2) * kx * ky;
  };
  let m2 = 0;
  for (const [outer, ...holes] of polygons)
    if (outer) m2 += ringM2(outer) - holes.reduce((s, h) => s + ringM2(h), 0);
  return m2;
}

/** Metres from `pt` to the nearest of `polygons`: 0 inside one. */
export function distanceToPolygonsM(pt: Pos, polygons: Polygon[]): number {
  if (polygons.some((polygon) => pointInPolygon(pt, polygon))) return 0;
  let d = Infinity;
  for (const polygon of polygons) {
    for (const ring of polygon)
      for (const [a, b] of segments(ring))
        d = Math.min(d, segmentDistanceM(pt, a, b));
  }
  return d;
}
