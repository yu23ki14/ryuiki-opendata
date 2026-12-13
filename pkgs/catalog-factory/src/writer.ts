/**
 * Writing to KUKAN drafts with the caller's token. Only drafts the factory
 * made are touched: a published package or a non-factory draft of the same
 * name is refused before anything is written. No publish, no delete.
 *
 * KUKAN's `PUT /packages/{id}` also updates *active* packages (as a full
 * replacement), so every PUT re-reads the draft just before it and sends the
 * whole body — a draft published meanwhile is refused, never half-overwritten.
 */

import {
  distanceToPolygonsM,
  GeometryError,
  type Polygon,
  type Pos,
  shapesIntersectPolygon,
  toShapes,
} from "@ryuiki/watershed-api/src/geo";
import {
  ID_VERSION,
  LEVELS,
  type Result,
} from "@ryuiki/watershed-api/src/service";
import type { WatershedRow } from "@ryuiki/watershed-api/src/watershedIndex";
import type { MultiPolygon } from "geojson";
import { type Factory, SERVER_NAME, SERVER_VERSION } from "./factory";
import { type Footprint, footprint } from "./footprint";
import {
  CLIP_TOLERANCE_M,
  LIMITS,
  NAME_PATTERN,
  OVERLAP_DEFAULTS,
  type OverlapThresholds,
} from "./guide";
import {
  type Extras,
  type Fetch,
  KukanClient,
  KukanError,
  type KukanPackage,
  type KukanResource,
  ResourceUnreadable,
} from "./kukan";
import {
  AGENT_EXTRAS,
  DEFAULT_LICENSE_ID,
  isFactoryDraft,
  ROLE_KEY,
  type Role,
  roleOf,
  SERVER_EXTRAS,
  type Tagging,
  validatePackage,
} from "./rules";

/** Where the factory writes: the KUKAN instance and the factory's organization. */
export type KukanConfig = {
  baseUrl: string;
  org: string;
  /** Tests replace KUKAN with an in-memory fake. */
  fetch?: Fetch;
  /** point / admin-overlap: units sharing less than this are not tagged (default OVERLAP_DEFAULTS). */
  overlap?: OverlapThresholds;
  /** point / admin-overlap: no level starts after this (default TAG_TIME_BUDGET_MS; tests shorten it). */
  tagTimeBudgetMs?: number;
};

/** Agent-written geometry passed inline to tag_watersheds stays small. */
export const INLINE_GEOJSON_MAX_BYTES = 200_000;

/** clip: at most this many of the data's vertices are checked against the clip units (evenly spaced). */
export const CLIP_CHECK_MAX_VERTICES = 5_000;

/** point / admin-overlap: past this, no deeper level is started (the function has 30 s). */
export const TAG_TIME_BUDGET_MS = 15_000;

type Warning = { field: string; message: string };
type Hit = { id: string; level: number; ancestors: { id: string }[] };

/** Every vertex of the data: points, line vertices, ring vertices. */
function vertices(geometry: unknown): Pos[] {
  const s = toShapes(geometry);
  return [...s.points, ...s.lines.flat(), ...s.polygons.flat(2)];
}

/** At most `n` of `xs`, evenly spaced. */
function sample<T>(xs: T[], n: number): T[] {
  if (xs.length <= n) return xs;
  const step = xs.length / n;
  return Array.from({ length: n }, (_, i) => xs[Math.floor(i * step)]);
}

/** A tool answer that is not a success: returned as-is. */
class Refusal extends Error {
  constructor(readonly result: Result) {
    super(String(result.body.message ?? result.body.error));
  }
}

const refuse = (status: number, error: string, message: string): never => {
  throw new Refusal({ status, body: { error, message } });
};

export class Writer {
  private readonly kukan: KukanClient;

  constructor(
    private readonly factory: Factory,
    private readonly config: KukanConfig,
    token: string,
  ) {
    this.kukan = new KukanClient(config.baseUrl, token, config.fetch);
  }

  /** Refusals and KUKAN errors become tool results the agent can act on. */
  private async run(f: () => Promise<Result>): Promise<Result> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof Refusal) return e.result;
      if (e instanceof ResourceUnreadable)
        return {
          status: e.status,
          body: { error: e.code, message: e.message },
        };
      if (e instanceof KukanError)
        return {
          status: e.status,
          body: {
            error: "kukan_error",
            kukan_status: e.status,
            kukan_title: e.title,
            message: e.detail || e.title,
          },
        };
      throw e;
    }
  }

  private draftUrl(name: string) {
    return `${this.config.baseUrl}/dataset/${encodeURIComponent(name)}`;
  }

  /** The factory draft `name`, or null if none; refuses published and non-factory packages. */
  private async optionalDraft(name: string): Promise<KukanPackage | null> {
    if (!NAME_PATTERN.test(name) || name.length > LIMITS.nameMaxLength)
      refuse(
        400,
        "bad_name",
        `name は ws- で始め、英小文字・数字・. _ - だけで ${LIMITS.nameMaxLength} 文字まで`,
      );
    const [active, draft] = await Promise.all([
      this.kukan.getPackage(name, "active"),
      this.kukan.getPackage(name, "draft"),
    ]);
    if (active)
      refuse(
        409,
        "published",
        `${name} は公開済み。公開済みのデータセットはファクトリーから変えない。別の名前にするか、人に相談する`,
      );
    if (draft && !isFactoryDraft(draft))
      refuse(
        409,
        "not_factory_draft",
        `${name} はファクトリーが作った下書きではない（extras に factory が無い）。別の名前にする`,
      );
    return draft;
  }

  private async requireDraft(name: string): Promise<KukanPackage> {
    const draft = await this.optionalDraft(name);
    if (!draft)
      refuse(
        404,
        "not_found",
        `下書き ${name} が無いか、このトークンでは見られない。先に create_or_update_draft を呼ぶ`,
      );
    return draft as KukanPackage;
  }

  private resourceOf(draft: KukanPackage, id: string): KukanResource {
    const r = draft.resources?.find((x) => x.id === id);
    if (!r)
      refuse(400, "not_in_draft", `${id} は ${draft.name} のリソースではない`);
    return r as KukanResource;
  }

  /** Rewrite a draft whole, after re-checking it is still a factory draft. */
  private async putDraft(
    name: string,
    change: (draft: KukanPackage) => {
      title: string | null;
      notes: string | null;
      extras: Extras;
    },
    ownerOrg: string,
    licenseId?: string,
  ): Promise<KukanPackage> {
    const draft = await this.requireDraft(name);
    return this.kukan.updatePackage(draft.id, {
      name,
      licenseId: licenseId ?? draft.licenseId ?? DEFAULT_LICENSE_ID,
      ownerOrg,
      ...change(draft),
    });
  }

  private async orgId(): Promise<string> {
    return (await this.kukan.getOrganization(this.config.org)).id;
  }

  createOrUpdateDraft(input: {
    name: string;
    title: string;
    notes: string;
    license_id?: string;
    extras: Extras;
  }): Promise<Result> {
    return this.run(async () => {
      const blocked = Object.keys(input.extras).filter((k) =>
        (SERVER_EXTRAS as readonly string[]).includes(k),
      );
      if (blocked.length)
        refuse(
          400,
          "server_extras",
          `${blocked.join("・")} はサーバーが書く。流域タグは tag_watersheds で付ける`,
        );
      const [existing, ownerOrg] = await Promise.all([
        this.optionalDraft(input.name),
        this.orgId(),
      ]);
      const body = (draft: KukanPackage | null) => ({
        title: input.title,
        notes: input.notes,
        extras: {
          ...(draft?.extras ?? {}),
          ...input.extras,
          factory: `${SERVER_NAME}@${SERVER_VERSION}`,
        },
      });
      const p = existing
        ? await this.putDraft(input.name, body, ownerOrg, input.license_id)
        : await this.kukan.createDraft({
            name: input.name,
            licenseId: input.license_id ?? DEFAULT_LICENSE_ID,
            ownerOrg,
            ...body(null),
          });
      return {
        status: existing ? 200 : 201,
        body: {
          name: p.name,
          id: p.id,
          state: p.state,
          created: !existing,
          url: this.draftUrl(p.name),
          missing_extras: AGENT_EXTRAS.filter((k) => !p.extras?.[k]),
        },
      };
    });
  }

  getUploadUrl(input: {
    name: string;
    filename: string;
    content_type: string;
    role: Role;
    title?: string;
    description?: string;
    resource_id?: string;
  }): Promise<Result> {
    return this.run(async () => {
      const draft = await this.requireDraft(input.name);
      let resourceId = input.resource_id;
      if (resourceId) {
        const r = this.resourceOf(draft, resourceId);
        if (roleOf(r) !== input.role)
          refuse(
            400,
            "role_mismatch",
            `${resourceId} は ${roleOf(r) ?? "role なし"} のリソース。${input.role} のファイルは新しいリソースにする（resource_id を渡さない）`,
          );
      } else {
        const r = await this.kukan.createResource(draft.id, {
          name: input.title ?? input.filename,
          description: input.description,
          extras: { [ROLE_KEY]: input.role },
        });
        resourceId = r.id;
      }
      const url = await this.kukan.uploadUrl(resourceId, {
        filename: input.filename,
        contentType: input.content_type,
      });
      return {
        status: 200,
        body: {
          resource_id: resourceId,
          upload_url: url,
          method: "PUT",
          headers: { "content-type": input.content_type },
          expires_in_s: 900,
          max_mb: LIMITS.fileMb,
          next: "ファイルを upload_url に PUT し（Content-Type を headers のとおりに）、complete_upload を呼ぶ",
        },
      };
    });
  }

  completeUpload(input: {
    name: string;
    resource_id: string;
  }): Promise<Result> {
    return this.run(async () => {
      this.resourceOf(await this.requireDraft(input.name), input.resource_id);
      const done = await this.kukan.uploadComplete(input.resource_id);
      return { status: 200, body: { resource_id: input.resource_id, ...done } };
    });
  }

  tagWatersheds(input: {
    name: string;
    tagging: Tagging;
    resource_id?: string;
    geojson?: Record<string, unknown>;
    watershed_ids?: string[] | string;
    /** The former name of watershed_ids (one ID), still accepted. */
    watershed_id?: string;
    /** point / admin-overlap: tag no deeper than this level. */
    max_level?: number;
  }): Promise<Result> {
    const deadline =
      Date.now() + (this.config.tagTimeBudgetMs ?? TAG_TIME_BUDGET_MS);
    return this.run(async () => {
      if (
        input.max_level !== undefined &&
        !(LEVELS as readonly number[]).includes(input.max_level)
      )
        refuse(
          400,
          "bad_request",
          `max_level は ${LEVELS.join("・")} のどれか`,
        );
      if (input.tagging === "clip" && input.max_level !== undefined)
        refuse(
          400,
          "bad_request",
          "max_level は point・admin-overlap のときだけ。clip のタグは渡した流域とその祖先",
        );
      if (!input.resource_id === !input.geojson)
        refuse(
          400,
          "bad_request",
          "resource_id か geojson のどちらか一方を渡す",
        );
      const clipIds = [
        ...new Set(
          [input.watershed_ids ?? [], input.watershed_id ?? []]
            .flat()
            .map((id) => id.trim())
            .filter(Boolean),
        ),
      ].sort();
      if (input.tagging === "clip" && clipIds.length === 0)
        refuse(
          400,
          "bad_request",
          "clip のときは切り出しに使った流域の ID をすべて watershed_ids に渡す",
        );
      if (input.tagging !== "clip" && clipIds.length)
        refuse(
          400,
          "bad_request",
          "watershed_ids は clip のときだけ。point・admin-overlap はデータの範囲から計算する",
        );
      if (
        input.geojson &&
        Buffer.byteLength(JSON.stringify(input.geojson)) >
          INLINE_GEOJSON_MAX_BYTES
      )
        refuse(
          413,
          "too_large",
          "geojson は小さな範囲だけにする。大きいデータはアップロードしたリソースの resource_id を渡す",
        );
      const [draft, ownerOrg] = await Promise.all([
        this.requireDraft(input.name),
        this.orgId(),
      ]);
      let geometry: unknown = input.geojson;
      if (input.resource_id) {
        const r = this.resourceOf(draft, input.resource_id);
        if (r.format && !/^(geo)?json$/i.test(r.format))
          refuse(
            400,
            "not_geojson",
            `resource_id には GeoJSON のリソースを渡す（このリソースは ${r.format}）。表のデータなら、範囲を表す GeoJSON（点や市町村の面）をアップロードして渡すか、geojson で渡す`,
          );
        geometry = await this.kukan.resourceJson(input.resource_id);
      }
      let fp: Footprint;
      try {
        fp = footprint(geometry);
      } catch (e) {
        if (e instanceof GeometryError)
          return refuse(400, "bad_request", `GeoJSON を読めない：${e.message}`);
        // Anything else is a bug here, but the caller can still go on with a
        // smaller extent: say so instead of a bare TypeError.
        return refuse(
          422,
          "unprocessable_geojson",
          `GeoJSON をまとめる途中で失敗した（${e instanceof Error ? e.message : String(e)}）。範囲を表す小さな GeoJSON（流域や市町村の境界など）を geojson で渡す`,
        );
      }
      const tags =
        input.tagging === "clip"
          ? await this.clipTags(fp, clipIds, draft)
          : await this.extentTags(fp.geojson, {
              deadline,
              maxLevel: input.max_level ?? LEVELS[LEVELS.length - 1],
            });
      const warnings: Warning[] = [...tags.warnings];
      if (fp.cellM > CLIP_TOLERANCE_M)
        warnings.push({
          field: "geometry",
          message: `データが大きいので、頂点 ${fp.sourceVertices} 個を約 ${fp.cellM} m の格子にまとめて（頂点 ${fp.vertices} 個）計算した。境界の近くの判定が粗い。範囲を表す小さな GeoJSON（市町村の境界など）を geojson で渡すと細かくなる`,
        });
      if (
        input.tagging === "admin-overlap" &&
        input.max_level === undefined &&
        !fp.hasPolygons &&
        tags.deepest &&
        (this.factory.watersheds.index.byId.get(tags.deepest)?.level ?? 1) > 1
      )
        warnings.push({
          field: "max_level",
          message: `admin-overlap に点や線だけを渡したので、それが入る小流域（${tags.deepest}）までタグが付いた。市町村など面の単位のデータなら、その範囲（面）を渡すか、max_level で階層を決める`,
        });
      await this.putDraft(
        input.name,
        (d) => {
          // The call's result replaces every tag; no clip list survives a non-clip call.
          const { clip_watershed_ids: _, ...rest } = d.extras ?? {};
          return {
            title: d.title,
            notes: d.notes,
            extras: {
              ...rest,
              watershed_ids: tags.ids,
              watershed_id_version: ID_VERSION,
              watershed_tagging: input.tagging,
              ...(input.tagging === "clip"
                ? { clip_watershed_ids: clipIds }
                : {}),
            },
          };
        },
        ownerOrg,
      );
      return {
        status: 200,
        body: {
          name: input.name,
          watershed_ids: tags.ids,
          deepest: tags.deepest,
          watershed_id_version: ID_VERSION,
          watershed_tagging: input.tagging,
          ...(input.tagging === "clip"
            ? { clip_watershed_ids: clipIds }
            : {
                excluded: tags.excluded,
                ...(input.max_level ? { max_level: input.max_level } : {}),
              }),
          simplified_m: fp.cellM,
          warnings,
        },
      };
    });
  }

  /** Units hit at `level`, or the intersect's own refusal (400 bad GeoJSON, 413 too wide, 500 mismatch). */
  private async hits(geometry: unknown, level: number): Promise<Hit[]> {
    const r = await this.factory.watersheds.intersect(geometry, level);
    if (r.status !== 200) throw new Refusal(r);
    return r.body.watersheds as Hit[];
  }

  /**
   * clip: the clip units and all their ancestors — from the IDs, never from
   * where the data lies. The data is only checked: it must touch the clip
   * units, and vertices farther than CLIP_TOLERANCE_M (plus the tile
   * outlines' own tolerance) outside them are reported as warnings.
   */
  private async clipTags(fp: Footprint, ids: string[], draft: KukanPackage) {
    const ws = this.factory.watersheds;
    const units: WatershedRow[] = [];
    for (const id of ids) {
      const unit = ws.index.byId.get(id);
      if (!unit) throw new Refusal(ws.get(id)); // 404 not_found, 410 retired
      units.push(unit);
    }
    // One CSV serves every ID today, so this only bites once several ID
    // versions are served side by side; it keeps a draft from mixing them.
    const versions = [
      ...new Set(units.map((u) => `${u.source_version} ${u.generated_at}`)),
    ];
    if (versions.length > 1)
      refuse(
        400,
        "version_mismatch",
        `watershed_ids の版がそろっていない（${versions.join("、")}）。同じ版の流域で切り出す`,
      );
    const warnings: Warning[] = [];
    const clipGeometry = draft.extras?.clip_geometry;
    if (clipGeometry && clipGeometry !== this.factory.clipVersion)
      warnings.push({
        field: "extras.clip_geometry",
        message: `clip_geometry が ${String(clipGeometry)} で、いまの流域ポリゴン（${this.factory.clipVersion}）と版が違う。いまの版で切り出し直す`,
      });

    const outlines = await Promise.all(
      ids.map(async (id) => {
        const r = await ws.geometry(id);
        if (r.status !== 200) throw new Refusal(r);
        return {
          id,
          polygons: (r.body.geometry as MultiPolygon).coordinates as Polygon[],
          toleranceM: (r.body.properties as { tolerance_m: number })
            .tolerance_m,
        };
      }),
    );
    const outline = outlines.flatMap((o) => o.polygons);
    const toleranceM = Math.max(...outlines.map((o) => o.toleranceM));
    const shapes = toShapes(fp.geojson);
    const untouched = outlines
      .filter((o) => !o.polygons.some((p) => shapesIntersectPolygon(shapes, p)))
      .map((o) => o.id);
    if (untouched.length === ids.length)
      refuse(
        400,
        "outside_watershed",
        `データが ${ids.join("・")} にかからない。切り出しに使った流域を確かめる`,
      );
    if (untouched.length)
      warnings.push({
        field: "watershed_ids",
        message: `データが ${untouched.join("・")} にかからない。切り出しに使っていない流域なら watershed_ids から外す（タグはその流域と祖先にも付く）`,
      });
    const allowedM = CLIP_TOLERANCE_M + toleranceM + fp.cellM;
    const checked = sample(vertices(fp.geojson), CLIP_CHECK_MAX_VERTICES);
    const outside = checked
      .map((v) => distanceToPolygonsM(v, outline))
      .filter((d) => d > allowedM);
    if (outside.length)
      warnings.push({
        field: "watershed_ids",
        message: `データの頂点が ${ids.join("・")} の和集合からはみ出している（調べた ${checked.length} 頂点のうち ${outside.length} 個が ${allowedM} m より外、最大 ${Math.round(Math.max(...outside))} m）。切り出しに使った流域をすべて watershed_ids に渡したか、切り出しを確かめる`,
      });

    const rows = [
      ...new Map(
        units
          .flatMap((u) => ws.catalogTags(u))
          .map((id) => [id, ws.index.byId.get(id) as WatershedRow]),
      ).values(),
    ].sort((a, b) => a.level - b.level || (a.id < b.id ? -1 : 1));
    return {
      ids: rows.map((r) => r.id),
      deepest: ids.length === 1 ? ids[0] : null,
      warnings,
      excluded: [],
    };
  }

  /**
   * Hits at `level` that hold enough of the data: a unit sharing less than
   * `minRatio` of the data's area, or less than `minM2`, only touches it at
   * the boundary and is dropped. Units that points or lines of the data touch
   * are always kept (they have no area), and so is the unit sharing the most
   * (data smaller than `minM2` still lies somewhere). Data too complex to
   * measure keeps every hit (`measured: false`).
   */
  private async substantial(geometry: unknown, level: number, hits: Hit[]) {
    const r = await this.factory.watersheds.overlaps(geometry, level);
    if (r.status === 413 && r.body.error === "too_complex")
      return { keep: hits, excluded: [], measured: false };
    if (r.status !== 200) throw new Refusal(r);
    const body = r.body as {
      data_m2: number;
      overlaps: { id: string; overlap_m2: number }[];
      touched: string[];
    };
    const { minRatio, minM2 } = this.config.overlap ?? OVERLAP_DEFAULTS;
    const m2 = new Map(body.overlaps.map((o) => [o.id, o.overlap_m2]));
    const keep: Hit[] = [];
    const excluded: {
      id: string;
      level: number;
      overlap_m2: number;
      overlap_ratio: number;
    }[] = [];
    const most = hits.reduce<Hit | null>(
      (best, h) =>
        (m2.get(h.id) ?? 0) > (best ? (m2.get(best.id) ?? 0) : 0) ? h : best,
      null,
    );
    for (const h of hits) {
      const shared = m2.get(h.id) ?? 0;
      const ratio = body.data_m2 > 0 ? shared / body.data_m2 : 0;
      if (
        h === most ||
        body.touched.includes(h.id) ||
        (shared >= minM2 && ratio >= minRatio)
      )
        keep.push(h);
      else
        excluded.push({
          id: h.id,
          level,
          overlap_m2: Math.round(shared),
          overlap_ratio: Number(ratio.toFixed(4)),
        });
    }
    return { keep, excluded, measured: true };
  }

  /**
   * point / admin-overlap: level by level while exactly one unit holds the
   * data; several systems → all of them. Units that only touch the data at
   * the boundary are not counted (see `substantial`).
   */
  private async extentTags(
    geometry: unknown,
    o: { deadline: number; maxLevel: number },
  ) {
    let ids: string[] = [];
    let deepest: string | null = null;
    const excluded: Awaited<ReturnType<Writer["substantial"]>>["excluded"] = [];
    const warnings: Warning[] = [];
    for (const level of LEVELS) {
      if (level > o.maxLevel) break;
      // Out of time: refuse rather than write tags that depend on the clock
      // (the same call must give the same tags).
      if (Date.now() > o.deadline)
        refuse(
          504,
          "timeout",
          `時間内に第${level}階層まで調べられなかった。タグは書いていない。範囲を表す小さな GeoJSON を geojson で渡すか、max_level を小さくする`,
        );
      let hits: Hit[];
      try {
        hits = await this.hits(geometry, level);
      } catch (e) {
        // Too wide to look deeper: keep what the coarser levels gave.
        if (e instanceof Refusal && e.result.status === 413 && level > 1) break;
        throw e;
      }
      const s = await this.substantial(
        geometry,
        level,
        hits.filter(
          (h) => deepest === null || h.ancestors.some((a) => a.id === deepest),
        ),
      );
      excluded.push(...s.excluded);
      if (!s.measured && warnings.length === 0)
        warnings.push({
          field: "watershed_ids",
          message:
            "データのポリゴンが細かすぎて重なりの面積を測れず、境界で接しているだけの流域を外せなかった。範囲を表す小さな GeoJSON（geojson）で呼び直す",
        });
      const inside = s.keep;
      if (level === 1 && inside.length > 1) {
        ids = inside.map((h) => h.id).sort();
        if (o.maxLevel > 1)
          warnings.push({
            field: "watershed_ids",
            message: `データが第1階層の ${ids.join("・")} にまたがるので、第1階層だけを付けた。max_level は上限で、深くする指定ではない。小流域まで付けたいときは、データを流域ごとに分けるか、流域で切り出して clip で付ける`,
          });
        break;
      }
      if (inside.length > 1)
        warnings.push({
          field: "watershed_ids",
          message: `データが第${level}階層の ${inside.map((h) => h.id).join("・")} にまたがるので、第${level - 1}階層までを付けた。max_level は上限で、深くする指定ではない。小流域まで付けたいときは、データを流域ごとに分けるか、流域で切り出して clip で付ける`,
        });
      if (inside.length !== 1) break;
      deepest = inside[0].id;
      ids = [...inside[0].ancestors.map((a) => a.id), deepest];
    }
    if (ids.length === 0)
      refuse(
        400,
        "no_watershed",
        "データがどの流域にもかからない（海の上など）",
      );
    return { ids, deepest, excluded, warnings };
  }

  validateDraft(input: { name: string }): Promise<Result> {
    return this.run(async () => {
      const [draft, ownerOrg] = await Promise.all([
        this.requireDraft(input.name),
        this.orgId(),
      ]);
      const source = draft.extras?.source_url;
      const dup =
        typeof source === "string" && source
          ? await this.kukan.searchActive({ source_url: source })
          : [];
      const v = validatePackage(draft, {
        clipVersion: this.factory.clipVersion,
        clipCredit: this.factory.watersheds.envelope.credit,
        ownerOrg,
      });
      if (dup.length)
        v.warnings.push({
          field: "extras.source_url",
          message: `公開済みのデータセットに同じ source_url がある：${dup.map((d) => d.name).join("、")}。重ならないか確かめる`,
        });
      return {
        status: 200,
        body: { name: input.name, url: this.draftUrl(input.name), ...v },
      };
    });
  }
}
