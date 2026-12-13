/** In-memory KUKAN, identity and chain for the tests: no network. */

import type { Address, Hex } from "viem";
import { type Chain, type MintThanks, NotSentError } from "../src/chain";
import type { Activity, Fetch, KukanPackage } from "../src/kukan";

export const KUKAN = "http://kukan.test";
export const IDENTITY = "http://identity.test";
export const TOKEN = "kukan_bridge_token";
export const LOOKUP_SECRET = "lookup-secret";
export const ORG = "00000000-0000-4000-8000-000000000001";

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
    [TOKEN, { id: "bridge-user", name: "bridge" }],
  ]);
  puts: { id: string; body: Record<string, unknown> }[] = [];
  pageSize = 100;

  publish(p: Partial<KukanPackage> & { id: string; name: string }, at: string) {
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
    this.activity.push({
      id: `act-${this.activity.length}`,
      createdAt: at,
      type: "package.published",
      userId: "reviewer",
      objectType: "package",
      objectId: pkg.id,
      data: {
        name: pkg.name,
        title: pkg.title,
        ownerOrg: pkg.ownerOrg,
        private: pkg.private,
        creatorUserId: pkg.creatorUserId,
      },
    });
    return pkg;
  }

  fetch: Fetch = async (input, init = {}) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const user = this.users.get(headers.get("x-kukan-api-key") ?? "");
    if (!user) return json(401, { detail: "Unauthorized" });
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = init.method ?? "GET";
    if (method === "GET" && path === "/users/me")
      return json(200, { ...user, displayName: null });
    if (method === "GET" && path === "/activity") {
      const since = url.searchParams.get("since") ?? "";
      const types = url.searchParams.getAll("type");
      const start = Number(url.searchParams.get("cursor") ?? 0);
      const all = this.activity.filter(
        (a) =>
          a.createdAt >= since && (!types.length || types.includes(a.type)),
      );
      const items = all.slice(start, start + this.pageSize);
      const next = start + this.pageSize;
      return json(200, {
        items,
        nextCursor: next < all.length ? String(next) : null,
      });
    }
    const m = /^\/packages\/([^/]+)$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const pkg = this.packages.get(id);
      if (!pkg) return json(404, { detail: "Not found" });
      if (method === "GET") return json(200, structuredClone(pkg));
      if (method === "PUT") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        this.puts.push({ id, body });
        // KUKAN: an active package is replaced whole; omitted → cleared.
        const next: KukanPackage = {
          id: pkg.id,
          state: pkg.state,
          creatorUserId: pkg.creatorUserId,
          name: (body.name as string) ?? pkg.name,
          title: (body.title as string | null) ?? null,
          notes: (body.notes as string | null) ?? null,
          licenseId: (body.licenseId as string | null) ?? null,
          ownerOrg: (body.ownerOrg as string | null) ?? null,
          private: (body.private as boolean) ?? false,
          type: (body.type as string) ?? "dataset",
          extras: (body.extras as Record<string, unknown>) ?? {},
          tags: (body.tags as { name: string }[]) ?? [],
          groups: (body.groups as { name: string }[]) ?? [],
        };
        this.packages.set(id, next);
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
  wearers = new Set<string>();
  hatMints: { hatId: bigint; wearer: Address }[] = [];
  thanks: MintThanks[] = [];
  /** Make the next mintThanks fail: "not_sent" (simulation) or "unknown". */
  failNext?: "not_sent" | "unknown";
  private n = 0;

  private tx(): Hex {
    this.n += 1;
    return `0x${this.n.toString(16).padStart(64, "0")}`;
  }
  async isWearerOfHat(wearer: Address, hatId: bigint) {
    return this.wearers.has(`${hatId}:${wearer.toLowerCase()}`);
  }
  async mintHat(hatId: bigint, wearer: Address) {
    this.hatMints.push({ hatId, wearer });
    this.wearers.add(`${hatId}:${wearer.toLowerCase()}`);
    return this.tx();
  }
  async mintThanks(m: MintThanks) {
    const fail = this.failNext;
    this.failNext = undefined;
    if (fail === "not_sent") throw new NotSentError("mint allowance exceeded");
    if (fail === "unknown") throw new Error("timeout waiting for receipt");
    this.thanks.push(m);
    return this.tx();
  }
}
