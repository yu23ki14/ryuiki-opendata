/**
 * Builds the Factory from parts that run anywhere (Node and workerd): no
 * file system, no process.env. `src/load.ts` adds the Node defaults (local
 * files, process.env); the Worker (`src/worker.ts`) calls this directly.
 */

import { releaseInfo } from "@ryuiki/watershed-api/src/load";
import type { WatershedService } from "@ryuiki/watershed-api/src/service";
import { type AsyncBuffer, asyncBufferFromUrl } from "hyparquet";
import { Factory } from "./factory";
import { GeometryReader } from "./geometry";
import { OVERLAP_DEFAULTS } from "./guide";
import type { KukanConfig } from "./writer";

export type Env = Record<string, string | undefined>;

/**
 * The factory over `watersheds`, reading polygons from the parquet at
 * `location` (default: the pinned release's `watersheds.parquet`).
 * `openFile` opens a location that is not an http(s) URL (Node only).
 */
export function makeFactory(
  watersheds: WatershedService,
  kukan: KukanConfig | null,
  location?: string,
  openFile?: (path: string) => Promise<AsyncBuffer>,
): Factory {
  const release = releaseInfo("watersheds.parquet");
  const where = location || release.url;
  const reader = new GeometryReader(() => {
    if (/^https?:\/\//.test(where)) return asyncBufferFromUrl({ url: where });
    if (!openFile) throw new Error("WATERSHED_PARQUET must be an http(s) URL");
    return openFile(where);
  });
  return new Factory(watersheds, reader, release, kukan);
}

/**
 * Read by the entry points only, so tests never pick up a shell's KUKAN.
 * `KUKAN_URL` (e.g. https://kukan.example.jp), `KUKAN_ORG` (the factory's
 * organization name), and `TAG_MIN_OVERLAP_RATIO` / `TAG_MIN_OVERLAP_M2`
 * (point / admin-overlap thresholds, default OVERLAP_DEFAULTS).
 */
export function kukanConfigFrom(env: Env): KukanConfig | null {
  const baseUrl = env.KUKAN_URL?.replace(/\/+$/, "");
  if (!baseUrl) return null;
  const num = (v: string | undefined, fallback: number) => {
    if (v === undefined || v === "") return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0)
      throw new Error(`overlap threshold must be a number ≥ 0, got ${v}`);
    return n;
  };
  return {
    baseUrl,
    org: env.KUKAN_ORG || "ryuiki-opendata",
    overlap: {
      minRatio: num(env.TAG_MIN_OVERLAP_RATIO, OVERLAP_DEFAULTS.minRatio),
      minM2: num(env.TAG_MIN_OVERLAP_M2, OVERLAP_DEFAULTS.minM2),
    },
  };
}
