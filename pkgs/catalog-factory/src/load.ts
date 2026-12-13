/**
 * Builds the Factory in Node (local server, Vercel, tests).
 *
 * - Watershed attributes: watershed-api's service over `data/watersheds/japan/`
 *   (read from the repo here, inlined into the bundle on Vercel).
 * - Polygons: `watersheds.parquet` of the release watershed-api pins in its
 *   `release.json` (the same run as its PMTiles and the committed CSV), read
 *   by HTTP Range. `WATERSHED_PARQUET` overrides it with a URL or local file.
 *
 * The Worker (`src/worker.ts`) uses `src/setup.ts` instead: hyparquet's
 * workerd build has no `asyncBufferFromFile`.
 */

import {
  loadService,
  type ServiceData,
  serviceFromData,
} from "@ryuiki/watershed-api/src/load";
import type { WatershedService } from "@ryuiki/watershed-api/src/service";
import { asyncBufferFromFile } from "hyparquet";
import { type Env, kukanConfigFrom, makeFactory } from "./setup";
import type { KukanConfig } from "./writer";

const make = (
  watersheds: WatershedService,
  parquet: string | undefined,
  kukan: KukanConfig | null,
) =>
  makeFactory(
    watersheds,
    kukan,
    parquet ?? process.env.WATERSHED_PARQUET,
    asyncBufferFromFile,
  );

/** `kukanConfigFrom` over process.env by default (see src/setup.ts). */
export const kukanConfig = (env: Env = process.env): KukanConfig | null =>
  kukanConfigFrom(env);

/** The factory over inlined data files (the Vercel function). */
export const factoryFromData = (data: ServiceData, kukan: KukanConfig | null) =>
  make(serviceFromData(data), undefined, kukan);

/** The factory over the repo's data files (local server, tests). */
export const loadFactory = (
  parquet?: string,
  kukan: KukanConfig | null = null,
) => make(loadService(), parquet, kukan);
