/** In-memory KUKAN, identity and chain for the tests: no network. */

import type { Address, Hex } from "viem";
import {
  type Chain,
  NotSentError,
  type ShareTransfer,
  shareTokenId,
} from "../src/chain";
import type { Activity, Fetch, KukanPackage } from "../src/kukan";

export const KUKAN = "http://kukan.test";
export const IDENTITY = "http://identity.test";
export const TOKEN = "kukan_bridge_token";
export const LOOKUP_SECRET = "lookup-secret";
export const ORG = "00000000-0000-4000-8000-000000000001";
/** The bridge's own KUKAN user (the owner of TOKEN). */
export const BRIDGE_USER = "bridge-user";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export class FakeKukan {
  packages = new Map<string, KukanPackage>();
  activity: Activity[] = [];
  /** token → user id */
  users = new Map<string, { id: string; name: string }>([
    [TOKEN, { id: BRIDGE_USER, name: "bridge" }],
  ]);
  puts: { id: string; body: Record<string, unknown> }[] = [];
  activityCalls: Record<string, string>[] = [];
  meCalls = 0;
  /**
   * Like KUKAN, every PUT is recorded as a `package.updated` by the caller,
   * at this time (inside the tests' window), so later runs see the bridge's
   * own writes in the feed. Null records nothing.
   */
  putTimestamp: string | null = "2026-12-12T12:00:00.000Z";
  /** KUKAN's clock: rows written less than 5 s before it are held back (ADR-075). */
  clock?: Date;
  pageSize = 100;

  /** Adds an active dataset and its activity (`package.published` by default). */
  publish(
    p: Partial<KukanPackage> & { id: string; name: string },
    at: string,
    type = "package.published",
  ) {
    const pkg: KukanPackage = {
      state: "active",
      ownerOrg: ORG,
      private: false,
      creatorUserId: "alice",
      extras: {},
      licenseId: "CC-BY-4.0",
      title: p.name,
      tags: [{ name: "相模川" }],
      groups: [{ name: "water" }],
      ...p,
    };
    this.packages.set(pkg.id, pkg);
    this.record(pkg, at, type, "reviewer");
    return pkg;
  }

  /** Records a `package.updated` of a dataset by `userId` (the dataset is unchanged). */
  update(id: string, userId: string, at: string) {
    const pkg = this.packages.get(id);
    if (!pkg) throw new Error(`no package ${id}`);
    this.record(pkg, at, "package.updated", userId);
  }

  private record(pkg: KukanPackage, at: string, type: string, userId: string) {
    this.activity.push({
      id: `act-${this.activity.length}`,
      timestamp: at,
      type,
      user: { id: userId, name: userId, displayName: null },
      package: {
        id: pkg.id,
        name: pkg.name,
        title: pkg.title ?? null,
        state: pkg.state,
        private: pkg.private,
      },
      organization: pkg.ownerOrg
        ? { id: pkg.ownerOrg, name: "ryuiki-opendata", title: null }
        : null,
    });
  }

  fetch: Fetch = async (input, init = {}) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const user = this.users.get(headers.get("x-kukan-api-key") ?? "");
    if (!user) return json(401, { detail: "Unauthorized" });
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = init.method ?? "GET";
    if (method === "GET" && path === "/users/me") {
      this.meCalls += 1;
      return json(200, { ...user, displayName: null });
    }
    if (method === "GET" && path === "/activity") {
      // ADR-075: `since` or `cursor`, never both; unknown params are ignored.
      const since = url.searchParams.get("since");
      const cursor = url.searchParams.get("cursor");
      if (since && cursor)
        return json(400, { detail: "Give since or cursor, not both" });
      this.activityCalls.push(Object.fromEntries(url.searchParams));
      const all = this.activity
        .map((a, i) => ({ a, i }))
        .filter(({ a }) => !since || a.timestamp >= since)
        .filter(
          ({ a }) =>
            !this.clock ||
            Date.parse(a.timestamp) <= this.clock.getTime() - 5_000,
        );
      const after = cursor === null ? -1 : Number(cursor);
      const rest = all.filter(({ i }) => i > after);
      const page = rest.slice(0, this.pageSize);
      const last = page.at(-1)?.i ?? after;
      return json(200, {
        items: page.map(({ a }) => a),
        cursor: last >= 0 ? String(last) : cursor,
        hasMore: rest.length > this.pageSize,
      });
    }
    const m = /^\/packages\/([^/]+)$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const pkg = this.packages.get(id);
      // KUKAN's GET without ?state= serves active datasets only.
      if (pkg?.state !== "active") return json(404, { detail: "Not found" });
      if (method === "GET")
        return json(200, {
          ...structuredClone(pkg),
          organization: pkg.ownerOrg
            ? {
                id: pkg.ownerOrg,
                name: pkg.ownerOrg === ORG ? "ryuiki-opendata" : "other",
              }
            : null,
        });
      if (method === "PUT") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        this.puts.push({ id, body });
        // KUKAN: an active package is replaced whole; omitted → cleared.
        const str = (k: string) => (body[k] as string | null) ?? null;
        const next: KukanPackage = {
          id: pkg.id,
          state: pkg.state,
          creatorUserId: pkg.creatorUserId,
          name: (body.name as string) ?? pkg.name,
          title: str("title"),
          notes: str("notes"),
          url: str("url"),
          version: str("version"),
          licenseId: str("licenseId"),
          author: str("author"),
          authorEmail: str("authorEmail"),
          maintainer: str("maintainer"),
          maintainerEmail: str("maintainerEmail"),
          ownerOrg: str("ownerOrg"),
          private: (body.private as boolean) ?? false,
          type: (body.type as string) ?? "dataset",
          extras: (body.extras as Record<string, unknown>) ?? {},
          tags: (body.tags as { name: string }[]) ?? [],
          groups: (body.groups as { name: string }[]) ?? [],
        };
        this.packages.set(id, next);
        if (this.putTimestamp)
          this.record(next, this.putTimestamp, "package.updated", user.id);
        return json(200, next);
      }
    }
    return json(404, { detail: "no route" });
  };
}

export class FakeIdentity {
  wallets = new Map<string, Address>();
  fetch: Fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (
      new Headers(init.headers).get("x-toban-lookup-secret") !== LOOKUP_SECRET
    )
      return json(401, { error: "unauthorized" });
    if (url.searchParams.get("provider") !== "kukan")
      return json(404, { error: "not_found" });
    const wallet = this.wallets.get(url.searchParams.get("account_id") ?? "");
    return wallet ? json(200, { wallet }) : json(404, { error: "not_found" });
  };
}

/** Routes each request to the fake that owns its origin. */
export function router(kukan: FakeKukan, identity: FakeIdentity): Fetch {
  return (input, init) =>
    input.startsWith(IDENTITY)
      ? identity.fetch(input, init)
      : kukan.fetch(input, init);
}

export class FakeChain implements Chain {
  readonly chainId = 84532;
  readonly bridge: Address = `0x${"b".repeat(40)}`;
  static readonly HAT_ID = 0x0000000100020003n << 192n;
  readonly shareTokenId = shareTokenId(FakeChain.HAT_ID, this.bridge);
  /** The bridge's balance of its share token (the admin's initial supply). */
  balance = 1_000_000n;
  transfers: ShareTransfer[] = [];
  /** Make the next transferShare fail: "not_sent" (simulation) or "unknown". */
  failNext?: "not_sent" | "unknown";
  /** Make checkTransfer fail (a revert in simulation). */
  revertCheck = false;
  private n = 0;

  private tx(): Hex {
    this.n += 1;
    return `0x${this.n.toString(16).padStart(64, "0")}`;
  }
  async shareBalance() {
    return this.balance;
  }
  async checkTransfer(_t: ShareTransfer) {
    if (this.revertCheck)
      throw new NotSentError("ERC1155: transfer to non-ERC1155Receiver");
  }
  async transferShare(t: ShareTransfer) {
    const fail = this.failNext;
    this.failNext = undefined;
    if (fail === "not_sent")
      throw new NotSentError("No policies evaluated to outcome: Allow");
    if (fail === "unknown") throw new Error("timeout waiting for receipt");
    this.transfers.push(t);
    this.balance -= t.amount;
    return this.tx();
  }
}
