/**
 * The slice of KUKAN's REST API (`/api/v1`) the bridge uses. The token goes in
 * `x-kukan-api-key`; it is never logged or echoed.
 *
 * `GET /api/v1/activity` is KUKAN's ADR-075 (yu23ki14/kukan#2, branch
 * `feat/package-activity-feed`): oldest first; start with `since`, then pass
 * only the returned `cursor` while `hasMore`. Rows younger than 5 s are held
 * back, so a later run reads them.
 */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The global fetch, called unbound: workerd throws "Illegal invocation" when
 * `fetch` is called as a method (`this.fetcher(...)`), Node does not.
 */
export const globalFetch: Fetch = (input, init) => fetch(input, init);
export type Extras = Record<string, unknown>;

export type KukanUser = {
  id: string;
  name: string;
  displayName?: string | null;
};

/** One row of `GET /api/v1/activity` (KUKAN ADR-075). */
export type Activity = {
  id: string;
  /** `package.created` / `package.updated` / `package.published` / `package.deleted`, more later. */
  type: string;
  timestamp: string;
  user: { id: string; name: string; displayName: string | null } | null;
  /** The dataset as the change left it. */
  package: {
    id: string;
    name: string;
    title: string | null;
    state: string;
    private: boolean;
  };
  organization: { id: string; name: string; title: string | null } | null;
};

/** `cursor` is where to resume (non-null after the first read); `hasMore` says whether to. */
export type ActivityPage = {
  items: Activity[];
  cursor: string | null;
  hasMore: boolean;
};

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
  /** The owner organization, as GET returns it (not sent back on PUT). */
  organization?: { id: string; name: string } | null;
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
    private readonly fetcher: Fetch = globalFetch,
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

  /** KUKAN refuses `since` and `cursor` together. */
  activity(
    from: { since: string } | { cursor: string },
  ): Promise<ActivityPage> {
    const p = new URLSearchParams({ ...from, limit: "100" });
    return this.call("GET", `/activity?${p}`);
  }

  /** The active dataset, or null (KUKAN answers 404 for drafts and deleted ones). */
  async getPackage(id: string): Promise<KukanPackage | null> {
    try {
      return await this.call("GET", `/packages/${encodeURIComponent(id)}`);
    } catch (e) {
      if (e instanceof KukanError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * Changes a published dataset's extras: `change` gets the current extras
   * and returns the new ones, or null to leave the dataset alone. KUKAN's PUT
   * replaces an active package whole (omitted fields are cleared), so this
   * reads it right before and sends every other field back unchanged.
   * Returns the extras written, or null when nothing was.
   */
  async updateExtras(
    id: string,
    change: (extras: Extras) => Extras | null,
  ): Promise<Extras | null> {
    const pkg = await this.getPackage(id);
    if (!pkg) throw new KukanError(404, `package ${id} is not active`);
    const extras = change({ ...(pkg.extras ?? {}) });
    if (!extras) return null;
    await this.call("PUT", `/packages/${encodeURIComponent(id)}`, {
      ...fullBody(pkg),
      extras,
    });
    return extras;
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
