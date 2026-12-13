import { type Address, getAddress } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import type { ThanksConfig } from "../src/config";
import { IdentityClient } from "../src/identity";
import { KukanClient, type KukanPackage } from "../src/kukan";
import {
  EXTRAS_CONTRIBUTOR,
  EXTRAS_ROLE,
  EXTRAS_THANKS,
  type SyncDeps,
  sync,
} from "../src/sync";
import {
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
const CURATOR: Address = getAddress(
  "0x000000000000000000000000000000000000c0de",
);
const HAT = 42n;
const NOW = new Date("2026-12-13T06:00:00.000Z");
const RECENT = "2026-12-12T00:00:00.000Z";

const THANKS: ThanksConfig = {
  tokenAddress: "0x0000000000000000000000000000000000007A11",
  from: CURATOR,
  fromHatIds: [7n],
  amount: 5n * 10n ** 18n,
};

let kukan: FakeKukan;
let identity: FakeIdentity;
let chain: FakeChain;

function deps(thanks: ThanksConfig | null = THANKS): SyncDeps {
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
      chain: {
        chainId: chain.chainId,
        rpcUrl: "http://rpc.test",
        signer: {
          apiBaseUrl: "https://turnkey.test",
          organizationId: "org-test",
          signWith: chain.bridge,
          apiPublicKey: `02${"5".repeat(64)}`,
          apiPrivateKey: "6".repeat(64),
        },
        hatsAddress: `0x${"2".repeat(40)}`,
        timeFrameModuleAddress: `0x${"3".repeat(40)}`,
        contributorHatId: HAT,
      },
      thanks: thanks ?? undefined,
      lookbackHours: 168,
    },
    now: () => NOW,
  };
}

beforeEach(() => {
  kukan = new FakeKukan();
  identity = new FakeIdentity();
  identity.wallets.set("alice", ALICE);
  chain = new FakeChain();
});

describe("sync", () => {
  it("gives a connected creator the role and one THX per published dataset, and credits them", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    kukan.publish({ id: "p2", name: "sagami-fish" }, RECENT);

    const r = await sync(deps());

    expect(r.outcomes.map((o) => [o.status, o.hat, o.thanks])).toEqual([
      ["done", "minted", "sent"],
      ["done", "already", "sent"],
    ]);
    expect(chain.hatMints).toEqual([{ hatId: HAT, wearer: ALICE }]);
    expect(chain.thanks).toEqual([
      expect.objectContaining({
        token: THANKS.tokenAddress,
        from: CURATOR,
        to: ALICE,
        value: 5n * 10n ** 18n,
        relatedRoles: [{ hatId: 7n, wearer: CURATOR }],
        data: "https://catalog.test/dataset/sagami-wq",
      }),
      expect.objectContaining({
        data: "https://catalog.test/dataset/sagami-fish",
      }),
    ]);
    const extras = kukan.packages.get("p1")?.extras;
    expect(extras?.[EXTRAS_CONTRIBUTOR]).toBe(ALICE);
    expect(extras?.[EXTRAS_THANKS]).toBe(`84532:${r.outcomes[0].thanksTx}`);
  });

  it("sends nothing the second time over the same events", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    await sync(deps());
    const putsAfterFirst = kukan.puts.length;

    const r = await sync(deps());

    expect(r.outcomes[0]).toMatchObject({ status: "already_done" });
    expect(chain.hatMints).toHaveLength(1);
    expect(chain.thanks).toHaveLength(1);
    expect(kukan.puts).toHaveLength(putsAfterFirst);
  });

  it("handles a dataset once even when it was published twice in the window", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    kukan.publish({ id: "p1", name: "sagami-wq" }, "2026-12-12T01:00:00.000Z");
    const r = await sync(deps());
    expect(r.outcomes).toHaveLength(1);
    expect(chain.thanks).toHaveLength(1);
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
    expect(chain.hatMints).toEqual([]);
    expect(chain.thanks).toEqual([]);
    expect(kukan.puts).toEqual([]);
  });

  it("acts on the dataset as it is now, not as the event says", async () => {
    const pkg = kukan.publish({ id: "p1", name: "made-private" }, RECENT);
    pkg.private = true;
    const r = await sync(deps());
    expect(r.outcomes[0].status).toBe("skipped_private");
    expect(chain.hatMints).toEqual([]);
  });

  it("gives only the role and the credit when THX is not configured", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);

    const r = await sync(deps(null));

    expect(r.outcomes[0]).toMatchObject({
      status: "done",
      hat: "minted",
      thanks: "disabled",
    });
    expect(chain.thanks).toEqual([]);
    const extras = kukan.packages.get("p1")?.extras ?? {};
    expect(extras[EXTRAS_CONTRIBUTOR]).toBe(ALICE);
    expect(EXTRAS_THANKS in extras).toBe(false);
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

    await sync(deps());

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
      },
    });
  });

  it("clears the marker to retry when the THX never reached the chain", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    chain.failNext = "not_sent";

    const first = await sync(deps());
    expect(first.outcomes[0]).toMatchObject({
      status: "error",
      thanks: "failed",
    });
    expect(EXTRAS_THANKS in (kukan.packages.get("p1")?.extras ?? {})).toBe(
      false,
    );

    const second = await sync(deps());
    expect(second.outcomes[0]).toMatchObject({
      status: "done",
      thanks: "sent",
    });
    expect(chain.thanks).toHaveLength(1);
  });

  it("leaves `pending` when the THX may have been sent, and does not send again", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    chain.failNext = "unknown";

    await sync(deps());
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_THANKS]).toMatch(
      new RegExp(`^pending:${NOW.toISOString()}:`),
    );

    const second = await sync(deps());
    expect(second.outcomes[0]).toMatchObject({ status: "already_done" });
    expect(chain.thanks).toHaveLength(0);
  });

  it("does not send THX from the creator to themselves", async () => {
    identity.wallets.set("alice", CURATOR);
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({ status: "done", thanks: "self" });
    expect(chain.thanks).toEqual([]);
  });

  it("reads every page of the activity: `since` first, then only `cursor`", async () => {
    kukan.pageSize = 2;
    for (let i = 0; i < 5; i++)
      kukan.publish({ id: `p${i}`, name: `d${i}` }, RECENT);
    const r = await sync(deps());
    expect(r.outcomes).toHaveLength(5);
    expect(chain.thanks).toHaveLength(5);
    expect(
      kukan.activityCalls.map((q) => Object.keys(q).sort().join()),
    ).toEqual(["limit,since", "cursor,limit", "cursor,limit"]);
  });

  it("counts only publications: package.published, or package.created already active", async () => {
    kukan.publish(
      { id: "p1", name: "updated-only" },
      RECENT,
      "package.updated",
    );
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

    const r = await sync(deps());

    expect(r.outcomes.map((o) => [o.name, o.status])).toEqual([
      ["created-active", "done"],
    ]);
    expect(chain.thanks).toHaveLength(1);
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

  it("writes nothing for the THX when the mint would revert, but still credits", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    chain.revertCheck = true;
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({
      status: "error",
      hat: "minted",
      thanks: "failed",
    });
    expect(r.outcomes[0].error).toContain("mint allowance exceeded");
    expect(kukan.puts).toHaveLength(1);
    const extras = kukan.packages.get("p1")?.extras ?? {};
    expect(extras[EXTRAS_CONTRIBUTOR]).toBe(ALICE);
    expect(EXTRAS_THANKS in extras).toBe(false);
  });

  it("does not let a failed role hold back the THX", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    chain.mintHat = async () => {
      throw new Error("Not authorized");
    };
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({
      status: "error",
      hat: "failed",
      thanks: "sent",
    });
    expect(chain.thanks).toHaveLength(1);
  });

  it("tries a failed role again on the next run", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    const mintHat = chain.mintHat.bind(chain);
    chain.mintHat = async () => {
      throw new Error("rpc blip");
    };
    await sync(deps(null));
    expect(EXTRAS_ROLE in (kukan.packages.get("p1")?.extras ?? {})).toBe(false);

    chain.mintHat = mintHat;
    const r = await sync(deps(null));
    expect(r.outcomes[0]).toMatchObject({ status: "done", hat: "minted" });
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_ROLE]).toBe("84532:42");

    const third = await sync(deps(null));
    expect(third.outcomes[0].status).toBe("already_done");
  });

  it("skips a dataset moved to another organization since, even with the org given by name", async () => {
    const pkg = kukan.publish({ id: "p1", name: "moved" }, RECENT);
    pkg.ownerOrg = "00000000-0000-4000-8000-000000000999";
    const d = deps();
    d.config.kukan.ownerOrg = "ryuiki-opendata";
    const r = await sync(d);
    expect(r.outcomes[0].status).toBe("skipped_other_org");
  });

  it("reports the tx when the THX was sent but could not be recorded", async () => {
    kukan.publish({ id: "p1", name: "sagami-wq" }, RECENT);
    const fetch = kukan.fetch;
    let puts = 0;
    kukan.fetch = async (input, init) => {
      if (init?.method === "PUT" && ++puts === 2)
        return new Response('{"detail":"down"}', { status: 503 });
      return fetch(input, init);
    };
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({ status: "error", thanks: "sent" });
    expect(r.outcomes[0].thanksTx).toMatch(/^0x/);
    expect(r.outcomes[0].error).toContain(r.outcomes[0].thanksTx);
    expect(kukan.packages.get("p1")?.extras?.[EXTRAS_THANKS]).toMatch(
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
        now.extras = { ...now.extras, [EXTRAS_THANKS]: "pending:other-run" };
      }
      return res;
    };
    const r = await sync(deps());
    expect(r.outcomes[0]).toMatchObject({ status: "done", thanks: "already" });
    expect(chain.thanks).toEqual([]);
  });

  it("stops starting datasets when the time budget runs out", async () => {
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
