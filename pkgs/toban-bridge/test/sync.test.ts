import { type Address, getAddress } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import { IdentityClient } from "../src/identity";
import { KukanClient, type KukanPackage } from "../src/kukan";
import { SHARE_ON_PUBLISH, SHARE_ON_UPDATE } from "../src/share-amounts";
import {
  EXTRAS_CONTRIBUTOR,
  EXTRAS_SHARE,
  EXTRAS_SHARE_UPDATES,
  type SyncDeps,
  type SyncResult,
  sync,
} from "../src/sync";
import {
  BRIDGE_USER,
  FakeChain,
  FakeIdentity,
  FakeKukan,
  IDENTITY,
  KUKAN,
  LOOKUP_SECRET,
  ORG,
  router,
  TOKEN,
} from "./fakes";

const ALICE: Address = getAddress("0x00000000000000000000000000000000000a11ce");
const CAROL: Address = getAddress("0x00000000000000000000000000000000000ca201");
const NOW = new Date("2026-12-13T06:00:00.000Z");
const RECENT = "2026-12-12T00:00:00.000Z";

let kukan: FakeKukan;
let identity: FakeIdentity;
let chain: FakeChain;

function deps(): SyncDeps {
  const fetch = router(kukan, identity);
  return {
    kukan: new KukanClient(KUKAN, TOKEN, fetch),
    identity: new IdentityClient(IDENTITY, LOOKUP_SECRET, fetch),
    chain,
    config: {
      kukan: {
        apiUrl: KUKAN,
        siteUrl: "https://catalog.test",
        token: TOKEN,
        ownerOrg: ORG,
      },
      lookbackHours: 168,
    },
    now: () => NOW,
  };
}

beforeEach(() => {
  kukan = new FakeKukan();
  identity = new FakeIdentity();
  identity.wallets.set("alice", ALICE);
  identity.wallets.set("carol", CAROL);
  chain = new FakeChain();
});

const publishes = (r: SyncResult) =>
  r.outcomes.filter((o) => o.event === "publish");
const updates = (r: SyncResult) =>
  r.outcomes.filter((o) => o.event === "update");

describe("sync: publication", () => {
  it("transfers SHARE_ON_PUBLISH of the bridge's shares to a connected creator once per dataset, and credits them", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    kukan.publish({ id: "p2", name: "sagami-fish" }, RECENT);

    const r = await sync(deps());

    expect(r.outcomes.map((o) => [o.event, o.status, o.share])).toEqual([
      ["publish", "done", "sent"],
      ["publish", "done", "sent"],
    ]);
    expect(r.outcomes[0]).toMatchObject({
      userId: "alice",
      amount: SHARE_ON_PUBLISH.toString(),
    });
    expect(chain.transfers).toEqual([
      {
        to: ALICE,
        amount: SHARE_ON_PUBLISH,
        data: "https://catalog.test/dataset/sagami-wq",
      },
      {
        to: ALICE,
        amount: SHARE_ON_PUBLISH,
        data: "https://catalog.test/dataset/sagami-fish",
      },
    ]);
    const extras = kukan.packages.get("p1")?.extras;
    expect(extras?.[EXTRAS_CONTRIBUTOR]).toBe(ALICE);
    expect(extras?.[EXTRAS_SHARE]).toBe(`84532:${r.outcomes[0].shareTx}`);
    // The THX markers are gone.
    expect(extras).not.toHaveProperty("toban_thanks");
  });

  it("transfers nothing the second time over the same events (and ignores its own writes)", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    await sync(deps());
    const putsAfterFirst = kukan.puts.length;
    // The bridge's writes are now in the feed as its own package.updated.
    expect(
      kukan.activity.filter((a) => a.user?.id === BRIDGE_USER).length,
    ).toBe(putsAfterFirst);

    const r = await sync(deps());

    expect(r.outcomes).toEqual([
      expect.objectContaining({ event: "publish", status: "already_done" }),
    ]);
    expect(chain.transfers).toHaveLength(1);
    expect(kukan.puts).toHaveLength(putsAfterFirst);
  });

  it("handles a dataset once even when it was published twice in the window", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    kukan.publish({ id: "p1", name: "sagami-wq" }, "2026-12-12T01:00:00.000Z");
    const r = await sync(deps());
    expect(r.outcomes).toHaveLength(1);
    expect(chain.transfers).toHaveLength(1);
  });

  it("skips creators without a wallet, private datasets, other organizations and old events", async () => {
    kukan.publish({ id: "p1", name: "bob-data", creatorUserId: "bob" }, RECENT);
    kukan.publish({ id: "p2", name: "rare-species", private: true }, RECENT);
    kukan.publish(
      {
        id: "p3",
        name: "other-org",
        ownerOrg: "00000000-0000-4000-8000-000000000999",
      },
      RECENT,
    );
    kukan.publish({ id: "p4", name: "old" }, "2026-11-01T00:00:00.000Z");

    const r = await sync(deps());

    expect(r.outcomes.map((o) => [o.name, o.status])).toEqual([
      ["bob-data", "skipped_not_connected"],
      ["rare-species", "skipped_private"],
      ["other-org", "skipped_other_org"],
    ]);
    expect(chain.transfers).toEqual([]);
    expect(kukan.puts).toEqual([]);
  });

  it("pays a creator who connects later, on a run within the window", async () => {
    kukan.publish({ id: "p1", name: "bob-data", creatorUserId: "bob" }, RECENT);
    expect((await sync(deps())).outcomes[0].status).toBe(
      "skipped_not_connected",
    );
    const BOB = getAddress(`0x${"0b".repeat(20)}`);
    identity.wallets.set("bob", BOB);
    expect((await sync(deps())).outcomes[0]).toMatchObject({
      status: "done",
      share: "sent",
    });
    expect(chain.transfers.map((t) => t.to)).toEqual([BOB]);
  });

  it("acts on the dataset as it is now, not as the event says", async () => {
    const pkg = kukan.publish({ id: "p1", name: "made-private" }, RECENT);
    pkg.private = true;
    const r = await sync(deps());
    expect(r.outcomes[0].status).toBe("skipped_private");
    expect(chain.transfers).toEqual([]);
    expect(kukan.puts).toEqual([]);
  });

  it("keeps every other field of the dataset when it adds extras", async () => {
    kukan.publish(
      {
        id: "p1",
        name: "sagami-wq",
        title: "相模川の水質",
        notes: "説明",
        url: "https://example.org/src",
        version: "2026",
        author: "〇〇の会",
        authorEmail: "a@example.org",
        maintainer: "担当",
        maintainerEmail: "m@example.org",
        type: "dataset",
        licenseId: "CC-BY-4.0",
        extras: {
          watershed_ids: ["830307"],
          source_url: "https://example.org",
        },
        tags: [{ name: "相模川" }, { name: "水質" }],
        groups: [{ name: "water" }],
      },
      RECENT,
    );

    const r = await sync(deps());

    expect(kukan.packages.get("p1")).toMatchObject({
      name: "sagami-wq",
      title: "相模川の水質",
      notes: "説明",
      url: "https://example.org/src",
      version: "2026",
      author: "〇〇の会",
      authorEmail: "a@example.org",
      maintainer: "担当",
      maintainerEmail: "m@example.org",
      type: "dataset",
      licenseId: "CC-BY-4.0",
      ownerOrg: ORG,
      private: false,
      tags: [{ name: "相模川" }, { name: "水質" }],
      groups: [{ name: "water" }],
      extras: {
        watershed_ids: ["830307"],
        source_url: "https://example.org",
        [EXTRAS_CONTRIBUTOR]: ALICE,
        [EXTRAS_SHARE]: `84532:${r.outcomes[0].shareTx}`,
      },
    });
  });

  it("clears the claim to retry when the transfer never reached the chain (NotSentError)", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    chain.failNext = "not_sent";

    const first = await sync(deps());
    expect(first.outcomes[0]).toMatchObject({
      status: "error",
      share: "failed",
    });
    expect(first.outcomes[0].error).toContain("No policies evaluated");
    const extras = kukan.packages.get("p1")?.extras ?? {};
    expect(EXTRAS_SHARE in extras).toBe(false);
    expect(extras[EXTRAS_CONTRIBUTOR]).toBe(ALICE);

    const second = await sync(deps());
    expect(publishes(second)[0]).toMatchObject({
      status: "done",
      share: "sent",
    });
    expect(chain.transfers).toHaveLength(1);
  });

  it("leaves `pending` when the transfer may have been sent, does not send again, and reports it for review", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    chain.failNext = "unknown";

    await sync(deps());
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_SHARE]).toMatch(
      new RegExp(`^pending:${NOW.toISOString()}:`),
    );

    const second = await sync(deps());
    expect(second.outcomes[0]).toMatchObject({ status: "pending_review" });
    expect(chain.transfers).toHaveLength(0);
  });

  it("does not transfer to the bridge itself", async () => {
    identity.wallets.set("alice", chain.bridge);
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({ status: "done", share: "self" });
    expect(chain.transfers).toEqual([]);
  });

  it("reads every page of the activity: `since` first, then only `cursor`", async () => {
    kukan.pageSize = 2;
    // Keep the bridge's own writes out of the feed, so the pages are fixed.
    kukan.putTimestamp = null;
    for (let i = 0; i < 5; i++)
      kukan.publish({ id: `p${i}`, name: `d${i}` }, RECENT);
    const r = await sync(deps());
    expect(r.outcomes).toHaveLength(5);
    expect(chain.transfers).toHaveLength(5);
    expect(
      kukan.activityCalls.map((q) => Object.keys(q).sort().join()),
    ).toEqual(["limit,since", "cursor,limit", "cursor,limit"]);
  });

  it("counts publications (package.published, or package.created already active) and updates, nothing else", async () => {
    kukan.publish(
      { id: "p2", name: "created-draft", state: "draft" },
      RECENT,
      "package.created",
    );
    kukan.publish(
      { id: "p3", name: "created-active" },
      RECENT,
      "package.created",
    );
    kukan.publish(
      { id: "p4", name: "deleted-only" },
      RECENT,
      "package.deleted",
    );
    kukan.update("p3", "carol", RECENT);

    const r = await sync(deps());

    expect(r.outcomes.map((o) => [o.event, o.name, o.status])).toEqual([
      ["publish", "created-active", "done"],
      ["update", "created-active", "done"],
    ]);
    expect(chain.transfers.map((t) => t.amount)).toEqual([
      SHARE_ON_PUBLISH,
      SHARE_ON_UPDATE,
    ]);
  });

  it("picks up on a later run a row KUKAN held back for being younger than 5 s", async () => {
    kukan.clock = NOW;
    kukan.publish({ id: "p1", name: "just-now" }, "2026-12-13T05:59:58.000Z");
    expect((await sync(deps())).outcomes).toEqual([]);

    kukan.clock = new Date(NOW.getTime() + 900_000);
    const later = await sync({ ...deps(), now: () => kukan.clock as Date });
    expect(later.outcomes.map((o) => [o.name, o.status])).toEqual([
      ["just-now", "done"],
    ]);
  });

  it("skips a dataset deleted since it was published", async () => {
    const pkg = kukan.publish({ id: "p1", name: "gone" }, RECENT);
    pkg.state = "deleted";
    const r = await sync(deps());
    expect(r.outcomes[0].status).toBe("skipped_not_active");
  });

  it("writes no claim when the transfer would revert, but still credits", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    chain.revertCheck = true;
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({ status: "error", share: "failed" });
    expect(r.outcomes[0].error).toContain("ERC1155Receiver");
    expect(kukan.puts).toHaveLength(1);
    const extras = kukan.packages.get("p1")?.extras ?? {};
    expect(extras[EXTRAS_CONTRIBUTOR]).toBe(ALICE);
    expect(EXTRAS_SHARE in extras).toBe(false);
  });

  it("skips a dataset moved to another organization since, even with the org given by name", async () => {
    const pkg = kukan.publish({ id: "p1", name: "moved" }, RECENT);
    pkg.ownerOrg = "00000000-0000-4000-8000-000000000999";
    const d = deps();
    d.config.kukan.ownerOrg = "ryuiki-opendata";
    const r = await sync(d);
    expect(r.outcomes[0].status).toBe("skipped_other_org");
  });

  it("reports the tx when the shares were sent but could not be recorded", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    const fetch = kukan.fetch;
    let puts = 0;
    kukan.fetch = async (input, init) => {
      if (init?.method === "PUT" && ++puts === 2)
        return new Response('{"detail":"down"}', { status: 503 });
      return fetch(input, init);
    };
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({ status: "error", share: "sent" });
    expect(r.outcomes[0].shareTx).toMatch(/^0x/);
    expect(r.outcomes[0].error).toContain(r.outcomes[0].shareTx);
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_SHARE]).toMatch(
      /^pending:/,
    );
  });

  it("does not send when another run's claim replaced ours", async () => {
    const pkg: KukanPackage = kukan.publish(
      { id: "p1", name: "sagami-wq" },
      RECENT,
    );
    const put = kukan.fetch;
    kukan.fetch = async (input, init) => {
      const res = await put(input, init);
      if (init?.method === "PUT") {
        const now = kukan.packages.get(pkg.id) as KukanPackage;
        now.extras = { ...now.extras, [EXTRAS_SHARE]: "pending:other-run" };
      }
      return res;
    };
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({ status: "done", share: "already" });
    expect(chain.transfers).toEqual([]);
  });

  it("stops starting events when the time budget runs out", async () => {
    kukan.publish({ id: "p1", name: "d1" }, RECENT);
    kukan.publish({ id: "p2", name: "d2" }, RECENT);
    let t = NOW.getTime();
    const r = await sync({
      ...deps(),
      now: () => {
        t += 30_000;
        return new Date(t);
      },
      budgetMs: 40_000,
    });
    expect(r.truncated).toBe(true);
    expect(r.outcomes).toHaveLength(1);
  });
});

describe("sync: failures around the transfer", () => {
  it("keeps the tx in the outcome when the credit fails after a send", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    const fetch = kukan.fetch;
    let puts = 0;
    kukan.fetch = async (input, init) => {
      if (init?.method === "PUT" && ++puts > 2)
        return new Response('{"detail":"down"}', { status: 503 });
      return fetch(input, init);
    };
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({ status: "done", share: "sent" });
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_CONTRIBUTOR]).toBe(ALICE);
  });

  it("reports a failed credit without losing an insufficient_budget", async () => {
    chain.balance = 1n;
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    const fetch = kukan.fetch;
    kukan.fetch = async (input, init) =>
      init?.method === "PUT"
        ? new Response('{"detail":"down"}', { status: 503 })
        : fetch(input, init);
    const r = await sync(deps());
    expect(r.outcomes[0].status).toBe("insufficient_budget");
    expect(r.outcomes[0].error).toContain("credit: KUKAN 503");
  });

  it("turns a failed /users/me into an error for that update and goes on", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    kukan.update("p1", "carol", RECENT);
    kukan.publish({ id: "p2", name: "later" }, RECENT);
    const fetch = kukan.fetch;
    kukan.fetch = async (input, init) =>
      input.endsWith("/users/me")
        ? new Response('{"detail":"down"}', { status: 503 })
        : fetch(input, init);
    const r = await sync(deps());
    expect(r.outcomes.map((o) => [o.event, o.name, o.status])).toEqual([
      ["publish", "sagami-wq", "done"],
      ["update", "sagami-wq", "error"],
      ["publish", "later", "done"],
    ]);
    expect(r.outcomes[1].error).toContain("/users/me");
  });
});

describe("sync: budget", () => {
  it("sends nothing and reports insufficient_budget when the bridge holds too few shares, then pays once topped up", async () => {
    // The bridge is the role's original wearer: it must keep at least 1.
    chain.balance = SHARE_ON_PUBLISH;
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);

    const r = await sync(deps());

    expect(r.outcomes[0]).toMatchObject({
      event: "publish",
      status: "insufficient_budget",
    });
    expect(r.outcomes[0].error).toContain(`holds ${SHARE_ON_PUBLISH}`);
    expect(chain.transfers).toEqual([]);
    const extras = kukan.packages.get("p1")?.extras ?? {};
    expect(EXTRAS_SHARE in extras).toBe(false);
    expect(extras[EXTRAS_CONTRIBUTOR]).toBe(ALICE);

    chain.balance = SHARE_ON_PUBLISH + 1n;
    const later = await sync(deps());
    expect(publishes(later)[0]).toMatchObject({
      status: "done",
      share: "sent",
    });
    expect(chain.balance).toBe(1n);
  });

  it("does not pay an update either when short", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    await sync(deps());
    chain.balance = SHARE_ON_UPDATE;
    kukan.update("p1", "carol", RECENT);
    const r = await sync(deps());
    expect(r.outcomes.find((o) => o.event === "update")).toMatchObject({
      status: "insufficient_budget",
      userId: "carol",
    });
    expect(chain.transfers).toHaveLength(1);
    expect(kukan.packages.get("p1")?.extras).not.toHaveProperty(
      EXTRAS_SHARE_UPDATES,
    );
  });
});

describe("sync: update", () => {
  it("transfers SHARE_ON_UPDATE to another user who updated a published dataset, once per period", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, "2026-12-07T00:00:00.000Z");
    kukan.update("p1", "carol", "2026-12-08T00:00:00.000Z");
    kukan.update("p1", "carol", "2026-12-09T00:00:00.000Z");

    const r = await sync(deps());

    expect(updates(r)).toEqual([
      expect.objectContaining({
        status: "done",
        share: "sent",
        userId: "carol",
        amount: SHARE_ON_UPDATE.toString(),
      }),
    ]);
    expect(chain.transfers.at(-1)).toEqual({
      to: CAROL,
      amount: SHARE_ON_UPDATE,
      data: "https://catalog.test/dataset/sagami-wq",
    });
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_SHARE_UPDATES]).toEqual({
      carol: "2026-12",
    });

    // Another update in the same period, and a second run: nothing more.
    kukan.update("p1", "carol", "2026-12-12T00:00:00.000Z");
    const again = await sync(deps());
    expect(updates(again).map((o) => o.status)).toEqual(["already_done"]);
    expect(
      chain.transfers.filter((t) => t.amount === SHARE_ON_UPDATE),
    ).toHaveLength(1);
  });

  it("pays again in the next period, never for an earlier one", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, "2026-12-28T00:00:00.000Z");
    kukan.update("p1", "carol", "2026-12-30T00:00:00.000Z");
    kukan.update("p1", "carol", "2027-01-02T00:00:00.000Z");
    const now = () => new Date("2027-01-03T00:00:00.000Z");

    const r = await sync({ ...deps(), now });

    expect(updates(r).map((o) => [o.status, o.share])).toEqual([
      ["done", "sent"],
      ["done", "sent"],
    ]);
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_SHARE_UPDATES]).toEqual({
      carol: "2027-01",
    });
    // The December update is still in the window; January is recorded.
    const again = await sync({ ...deps(), now });
    expect(updates(again).map((o) => o.status)).toEqual([
      "already_done",
      "already_done",
    ]);
    expect(chain.transfers.map((t) => t.amount)).toEqual([
      SHARE_ON_PUBLISH,
      SHARE_ON_UPDATE,
      SHARE_ON_UPDATE,
    ]);
  });

  it("counts each user separately, and the creator's own updates too", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    kukan.update("p1", "carol", RECENT);
    kukan.update("p1", "alice", RECENT);
    const r = await sync(deps());
    expect(updates(r).map((o) => [o.userId, o.share])).toEqual([
      ["carol", "sent"],
      ["alice", "sent"],
    ]);
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_SHARE_UPDATES]).toEqual({
      carol: "2026-12",
      alice: "2026-12",
    });
  });

  it("ignores the bridge's own updates, reading its KUKAN user once per run", async () => {
    identity.wallets.set(BRIDGE_USER, CAROL);
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    kukan.update("p1", BRIDGE_USER, RECENT);
    kukan.update("p1", BRIDGE_USER, "2026-12-12T02:00:00.000Z");

    const r = await sync(deps());

    expect(r.outcomes.map((o) => o.event)).toEqual(["publish"]);
    expect(chain.transfers.map((t) => t.to)).toEqual([ALICE]);
    expect(kukan.meCalls).toBe(1);
  });

  it("does not ask KUKAN who the bridge is when there is no update", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    kukan.putTimestamp = "2026-01-01T00:00:00.000Z"; // outside the window
    await sync(deps());
    expect(kukan.meCalls).toBe(0);
  });

  it("ignores edits of drafts, and skips private datasets and unconnected users", async () => {
    kukan.publish(
      { id: "d1", name: "draft", state: "draft" },
      RECENT,
      "package.created",
    );
    kukan.update("d1", "carol", RECENT);
    const priv = kukan.publish({ id: "p2", name: "rare" }, RECENT);
    kukan.update("p2", "carol", RECENT);
    kukan.publish({ id: "p3", name: "open" }, RECENT);
    kukan.update("p3", "dave", RECENT);
    priv.private = true;

    const r = await sync(deps());

    expect(updates(r).map((o) => [o.name, o.status])).toEqual([
      ["rare", "skipped_private"],
      ["open", "skipped_not_connected"],
    ]);
    expect(chain.transfers.map((t) => t.amount)).toEqual([SHARE_ON_PUBLISH]);

    const DAVE = getAddress(`0x${"da".repeat(20)}`);
    identity.wallets.set("dave", DAVE);
    const later = await sync(deps());
    expect(updates(later).find((o) => o.name === "open")).toMatchObject({
      status: "done",
      share: "sent",
    });
  });

  it("puts back the previous period when the transfer never reached the chain", async () => {
    kukan.publish(
      {
        id: "p1",
        name: "sagami-wq",
        extras: {
          [EXTRAS_CONTRIBUTOR]: ALICE,
          [EXTRAS_SHARE]: "84532:0xabc",
          [EXTRAS_SHARE_UPDATES]: { carol: "2026-11", erin: "2026-12" },
        },
      },
      RECENT,
    );
    kukan.update("p1", "carol", RECENT);
    chain.failNext = "not_sent";

    const r = await sync(deps());

    expect(updates(r)[0]).toMatchObject({ status: "error", share: "failed" });
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_SHARE_UPDATES]).toEqual({
      carol: "2026-11",
      erin: "2026-12",
    });
    const again = await sync(deps());
    expect(updates(again)[0]).toMatchObject({ status: "done", share: "sent" });
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_SHARE_UPDATES]).toEqual({
      carol: "2026-12",
      erin: "2026-12",
    });
  });

  it("leaves a pending update claim for a human and does not send again", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    await sync(deps());
    kukan.update("p1", "carol", RECENT);
    chain.failNext = "unknown";
    await sync(deps());
    const claims = kukan.packages.get("p1")?.extras?.[EXTRAS_SHARE_UPDATES];
    expect(claims).toEqual({
      carol: expect.stringMatching(
        new RegExp(`^pending:2026-12:${NOW.toISOString()}:`),
      ),
    });
    const again = await sync(deps());
    expect(updates(again)[0].status).toBe("pending_review");
    expect(chain.transfers).toHaveLength(1);
  });
});
