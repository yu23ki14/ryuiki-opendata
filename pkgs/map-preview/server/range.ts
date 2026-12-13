// No Node imports: the Worker (worker/index.ts) bundles this too.

export type ByteRange = { start: number; end: number };

/**
 * Parse an HTTP Range header for a file of `size` bytes (PMTiles reads by
 * range). Returns null to send the whole file (no header, or a form we do not
 * serve, such as several ranges), "unsatisfiable" for a 416, or the inclusive
 * byte range for a 206.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | "unsatisfiable" | null {
  const m = header?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    // Suffix range: the last N bytes.
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}
