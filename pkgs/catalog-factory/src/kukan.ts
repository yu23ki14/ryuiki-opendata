/**
 * The slice of KUKAN's REST API (`/api/v1`, v0.51.1) the factory uses, called
 * with the contributor's own token. Request/response keys are camelCase.
 *
 * Never add publish (`POST /packages/{name}/publish`), delete, purge or the
 * CKAN `/api/3` routes here: the factory only writes drafts.
 */

export type Extras = Record<string, unknown>;

export type KukanResource = {
  id: string;
  packageId: string;
  name: string | null;
  description?: string | null;
  url: string | null;
  urlType: string | null;
  format: string | null;
  mimetype?: string | null;
  size: number | null;
  extras: Extras | null;
  pipelineStatus?: string | null;
};

export type KukanPackage = {
  id: string;
  name: string;
  title: string | null;
  notes: string | null;
  state: "draft" | "active" | "deleted";
  licenseId: string | null;
  ownerOrg: string | null;
  private: boolean;
  creatorUserId: string | null;
  extras: Extras | null;
  resources?: KukanResource[];
};

export type PackageBody = {
  name?: string;
  title?: string | null;
  notes?: string | null;
  licenseId?: string;
  ownerOrg?: string;
  extras?: Extras;
};

export class KukanError extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    readonly detail: string,
  ) {
    super(`KUKAN ${status} ${title}: ${detail}`);
  }
}

/** A resource the factory cannot read as GeoJSON: a tool answer, not a crash. */
export class ResourceUnreadable extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The largest resource tag_watersheds reads (the function has to parse it in memory). */
export const RESOURCE_JSON_MAX_BYTES = 64 * 1024 * 1024;
/** Time for reading a resource, both tries together (the function has 30 s). */
export const RESOURCE_READ_TIMEOUT_MS = 12_000;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The global fetch, called unbound: workerd throws "Illegal invocation" when
 * it is stored in a field and called as `this.fetchImpl(...)`.
 */
const globalFetch: Fetch = (input, init) => fetch(input, init);

/** The body as text, refusing past `maxBytes` without reading the rest. */
async function boundedText(res: Response, maxBytes: number): Promise<string> {
  const tooLarge = () =>
    new ResourceUnreadable(
      413,
      "too_large",
      `データが大きすぎて読めない（${maxBytes / 1024 / 1024} MB まで）。範囲を表す小さな GeoJSON を geojson で渡す`,
    );
  const declared = Number(res.headers.get("content-length"));
  if (declared > maxBytes) {
    await res.body?.cancel();
    throw tooLarge();
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ResourceUnreadable(
      400,
      "bad_request",
      "リソースが JSON（GeoJSON）として読めない。GeoJSON（UTF-8）のリソースを渡す",
    );
  }
}

export class KukanClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: Fetch = globalFetch,
  ) {}

  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await this.raw(method, path, body);
    if (!res.ok) throw await kukanError(res);
    return (await res.json()) as T;
  }

  private raw(
    method: string,
    path: string,
    body?: unknown,
    init: Pick<RequestInit, "signal" | "redirect"> = {},
  ) {
    return this.fetchImpl(`${this.baseUrl}/api/v1${path}`, {
      method,
      headers: {
        "x-kukan-api-key": this.token,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...init,
    });
  }

  /** The package in `state`, or null (KUKAN answers 404 for both "missing" and "not yours"). */
  async getPackage(
    nameOrId: string,
    state: "draft" | "active",
  ): Promise<KukanPackage | null> {
    const res = await this.raw(
      "GET",
      `/packages/${encodeURIComponent(nameOrId)}?state=${state}`,
    );
    if (res.status === 404) return null;
    if (!res.ok) throw await kukanError(res);
    return (await res.json()) as KukanPackage;
  }

  createDraft(body: PackageBody): Promise<KukanPackage> {
    return this.call("POST", "/packages/drafts", body);
  }

  /**
   * KUKAN updates drafts *and active packages* here: partial on a draft
   * (`extras` replaced whole), full replacement on an active one. Callers
   * re-check the state just before and always send the whole body.
   */
  updatePackage(nameOrId: string, body: PackageBody): Promise<KukanPackage> {
    return this.call("PUT", `/packages/${encodeURIComponent(nameOrId)}`, body);
  }

  createResource(
    packageId: string,
    body: {
      name: string;
      description?: string;
      format?: string;
      extras?: Extras;
    },
  ): Promise<KukanResource> {
    return this.call(
      "POST",
      `/packages/${encodeURIComponent(packageId)}/resources`,
      { ...body, urlType: "upload" },
    );
  }

  getResource(id: string): Promise<KukanResource> {
    return this.call("GET", `/resources/${encodeURIComponent(id)}`);
  }

  /** A presigned S3 PUT URL (15 min). The PUT must send `Content-Type: contentType`. */
  async uploadUrl(
    id: string,
    body: { filename: string; contentType: string; format?: string },
  ): Promise<string> {
    const r = await this.call<{ upload_url: string }>(
      "POST",
      `/resources/${encodeURIComponent(id)}/upload-url`,
      body,
    );
    return r.upload_url;
  }

  uploadComplete(
    id: string,
  ): Promise<{ pipeline_status: string; job_id: string }> {
    return this.call(
      "POST",
      `/resources/${encodeURIComponent(id)}/upload-complete`,
      {},
    );
  }

  /** The uploaded GeoJSON/JSON of a resource (KUKAN refuses above 32 MB). */
  /**
   * The resource parsed as JSON. KUKAN's `/json` preview may fail on large
   * files (413 past its limit, or a gateway error): then the uploaded file
   * itself is read from `/download`. A redirect there (an external URL
   * resource) is not followed, so the token never leaves KUKAN. Both tries
   * share one timeout, and the body is read up to RESOURCE_JSON_MAX_BYTES.
   */
  async resourceJson(
    id: string,
    o: { timeoutMs?: number; maxBytes?: number } = {},
  ): Promise<unknown> {
    const path = `/resources/${encodeURIComponent(id)}`;
    const signal = AbortSignal.timeout(o.timeoutMs ?? RESOURCE_READ_TIMEOUT_MS);
    const maxBytes = o.maxBytes ?? RESOURCE_JSON_MAX_BYTES;
    try {
      const res = await this.raw("GET", `${path}/json`, undefined, { signal });
      if (res.ok) return parseJson(await boundedText(res, maxBytes));
      const err = await kukanError(res);
      // KUKAN serves /json only for JSON and GeoJSON resources.
      if (err.status === 415)
        throw new ResourceUnreadable(
          400,
          "not_geojson",
          "resource_id には GeoJSON のリソースを渡す（KUKAN がこのリソースを JSON として返さない。形式が GeoJSON・JSON でないか、形式が決まっていない）。GeoJSON なら .geojson のファイル名でアップロードし直す。表のデータなら、範囲を表す GeoJSON をアップロードして渡すか、geojson で渡す",
        );
      if (err.status !== 413 && err.status < 500) throw err;
      const dl = await this.raw("GET", `${path}/download`, undefined, {
        signal,
        redirect: "manual",
      });
      if (dl.status >= 300 && dl.status < 400)
        throw new ResourceUnreadable(
          400,
          "external_resource",
          "外部 URL のリソースはサーバーから読めない。ファイルをアップロードし直すか、範囲を表す小さな GeoJSON を geojson で渡す",
        );
      if (!dl.ok) throw await kukanError(dl);
      return parseJson(await boundedText(dl, maxBytes));
    } catch (e) {
      if (e instanceof Error && /^(TimeoutError|AbortError)$/.test(e.name))
        throw new ResourceUnreadable(
          504,
          "timeout",
          "KUKAN からリソースを時間内に読めなかった。範囲を表す小さな GeoJSON を geojson で渡す",
        );
      throw e;
    }
  }

  getOrganization(nameOrId: string): Promise<{ id: string; name: string }> {
    return this.call("GET", `/organizations/${encodeURIComponent(nameOrId)}`);
  }

  /** Published (indexed) packages whose extras match all of `extras` exactly. */
  async searchActive(
    extras: Record<string, string>,
  ): Promise<{ name: string; title: string | null }[]> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(extras)) q.set(`extras_${k}`, v);
    q.set("limit", "20");
    const r = await this.call<{ items: { name: string; title: string }[] }>(
      "GET",
      `/packages?${q}`,
    );
    return r.items;
  }
}

async function kukanError(res: Response): Promise<KukanError> {
  let title = res.statusText;
  let detail = "";
  try {
    const b = (await res.json()) as { title?: string; detail?: string };
    title = b.title ?? title;
    detail = b.detail ?? "";
  } catch {}
  return new KukanError(res.status, title, detail);
}
