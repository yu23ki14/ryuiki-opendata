/**
 * The slice of KUKAN's REST API (`/api/v1`) the bridge uses. The token goes in
 * `x-kukan-api-key`; it is never logged or echoed.
 *
 * `GET /api/v1/activity` is the interface agreed in yu23ki14/kukan#1 (and
 * written in #56); keep the two in step.
 */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export type Extras = Record<string, unknown>;

export type KukanUser = {
  id: string;
  name: string;
  displayName?: string | null;
};

export type ActivityType =
  | "package.created"
  | "package.updated"
  | "package.published"
  | "package.deleted";

export type Activity = {
  id: string;
  createdAt: string;
  type: ActivityType;
  userId: string | null;
  objectType: "package";
  objectId: string;
  data: {
    name: string;
    title?: string | null;
    ownerOrg: string | null;
    private: boolean;
    creatorUserId: string | null;
  };
};

export type ActivityPage = { items: Activity[]; nextCursor: string | null };

/** What GET /packages/:id returns that a full-replacement PUT must send back. */
export type KukanPackage = {
  id: string;
  name: string;
  state: "draft" | "active" | "deleted";
  title?: string | null;
  notes?: string | null;
  url?: string | null;
  version?: string | null;
  licenseId?: string | null;
  author?: string | null;
  authorEmail?: string | null;
  maintainer?: string | null;
  maintainerEmail?: string | null;
  ownerOrg: string | null;
  private: boolean;
  type?: string | null;
  creatorUserId: string | null;
  extras: Extras | null;
  tags?: { name: string }[];
  groups?: { name: string }[];
};

export class KukanError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(`KUKAN ${status}: ${detail}`);
  }
}

export class KukanClient {
  constructor(
    private readonly apiUrl: string,
    private readonly token: string,
    private readonly fetcher: Fetch = fetch,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown) {
    const res = await this.fetcher(`${this.apiUrl}/api/v1${path}`, {
      method,
      headers: {
        "x-kukan-api-key": this.token,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      // KUKAN's problem+json has `detail`; never include the request (token) here.
      const text = await res.text().catch(() => "");
      let detail = res.statusText;
      try {
        detail = (JSON.parse(text) as { detail?: string }).detail ?? detail;
      } catch {}
      throw new KukanError(res.status, detail);
    }
    return (await res.json()) as T;
  }

  me(): Promise<KukanUser> {
    return this.call("GET", "/users/me");
  }

  activity(q: {
    since: string;
    types: ActivityType[];
    cursor?: string | null;
  }): Promise<ActivityPage> {
    const p = new URLSearchParams({ since: q.since, limit: "100" });
    for (const t of q.types) p.append("type", t);
    if (q.cursor) p.set("cursor", q.cursor);
    return this.call("GET", `/activity?${p}`);
  }

  getPackage(id: string): Promise<KukanPackage> {
    return this.call("GET", `/packages/${encodeURIComponent(id)}`);
  }

  /**
   * Adds `extras` to a published dataset. KUKAN's PUT replaces an active
   * package whole (omitted fields are cleared), so this reads it right before
   * and sends every field back, changing only the extras.
   */
  async mergeExtras(id: string, extras: Extras): Promise<KukanPackage> {
    const pkg = await this.getPackage(id);
    if (pkg.state !== "active")
      throw new KukanError(409, `package ${id} is ${pkg.state}, not active`);
    return this.call("PUT", `/packages/${encodeURIComponent(id)}`, {
      ...fullBody(pkg),
      extras: { ...(pkg.extras ?? {}), ...extras },
    });
  }
}

/** The PUT body that reproduces `pkg` as it is. */
export function fullBody(pkg: KukanPackage) {
  return {
    name: pkg.name,
    title: pkg.title ?? null,
    notes: pkg.notes ?? null,
    url: pkg.url ?? null,
    version: pkg.version ?? null,
    licenseId: pkg.licenseId ?? null,
    author: pkg.author ?? null,
    authorEmail: pkg.authorEmail ?? null,
    maintainer: pkg.maintainer ?? null,
    maintainerEmail: pkg.maintainerEmail ?? null,
    ownerOrg: pkg.ownerOrg,
    private: pkg.private,
    type: pkg.type ?? "dataset",
    extras: pkg.extras ?? {},
    tags: (pkg.tags ?? []).map((t) => ({ name: t.name })),
    groups: (pkg.groups ?? []).map((g) => ({ name: g.name })),
  };
}
