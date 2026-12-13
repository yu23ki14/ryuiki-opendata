/**
 * One sync run (#56, #66): read KUKAN's activity (ADR-075) of the last
 * `lookbackHours` and hand out the bridge's role shares for contributions:
 *
 * - **publication** — `package.published`, or `package.created` already
 *   active (creating and publishing is one contribution, paid once, at
 *   publication): the creator gets `SHARE_ON_PUBLISH`, and is credited in
 *   the dataset's extras (`toban_contributor`);
 * - **update** — `package.updated` of a published dataset by anyone but the
 *   bridge's own KUKAN user: that user gets `SHARE_ON_UPDATE`, at most once
 *   per dataset and period (`src/share-amounts.ts`).
 *
 * The recipient's wallet comes from Toban identity; users who have not
 * connected one are skipped (a later run within the window picks them up).
 * The bridge puts no hat on anyone and mints nothing: it transfers shares of
 * the role an admin put on its own wallet.
 *
 * Every step is idempotent, so runs may cover the same window again. Before
 * sending, the bridge checks its balance (short → `insufficient_budget`,
 * nothing written), simulates, then claims the contribution in the dataset's
 * extras and reads the claim back:
 * - publication: `toban_share` = `pending:<time>:<nonce>`, then
 *   `<chainId>:<txHash>`; any value means "do not send";
 * - update: `toban_share_updates[<KUKAN user id>]` =
 *   `pending:<period>:<time>:<nonce>`, then `<period>`; a period at or after
 *   the update's means "do not send".
 * Only a send that never reached the chain (`NotSentError`) removes the
 * claim; otherwise `pending` stays for a human.
 * Runs should still not overlap (one cron, no manual run while it is on):
 * KUKAN's PUT has no compare-and-set, so the read-back narrows the race
 * between two runs to milliseconds but cannot close it.
 */

import { randomUUID } from "node:crypto";
import type { Address, Hex } from "viem";
import {
  type Chain,
  errorText,
  NotSentError,
  type ShareTransfer,
} from "./chain";
import type { SyncConfig } from "./config";
import type { IdentityClient } from "./identity";
import type { Activity, Extras, KukanClient, KukanPackage } from "./kukan";
import {
  PERIOD_PATTERN,
  SHARE_ON_PUBLISH,
  SHARE_ON_UPDATE,
  updatePeriodOf,
} from "./share-amounts";

export const EXTRAS_CONTRIBUTOR = "toban_contributor";
export const EXTRAS_SHARE = "toban_share";
export const EXTRAS_SHARE_UPDATES = "toban_share_updates";

/** The shares were sent but the claim could not be set to done: report the tx. */
class SentButUnrecorded extends Error {
  constructor(
    readonly tx: Hex,
    cause: unknown,
  ) {
    super(`sent ${tx}, but recording it failed: ${errorText(cause)}`);
  }
}

/** The bridge holds too few shares: nothing was claimed or sent. */
class InsufficientBudget extends Error {}

export type Outcome = {
  event: "publish" | "update";
  packageId: string;
  name: string;
  /** The KUKAN user who earns the shares (the creator, or the updater). */
  userId?: string;
  status:
    | "done"
    | "already_done"
    | "skipped_private"
    | "skipped_other_org"
    | "skipped_no_creator"
    | "skipped_not_connected"
    | "skipped_not_active"
    | "insufficient_budget"
    /** A claim is still `pending:` from an earlier run: a human checks the chain. */
    | "pending_review"
    | "error";
  share?: "sent" | "already" | "self" | "failed";
  /** Shares sent, as a decimal string (JSON has no bigint). */
  amount?: string;
  shareTx?: Hex;
  error?: string;
};

export type SyncResult = {
  since: string;
  outcomes: Outcome[];
  /** True when the time budget ran out before every event was handled. */
  truncated: boolean;
};

export type SyncDeps = {
  kukan: KukanClient;
  identity: IdentityClient;
  chain: Chain;
  config: Pick<SyncConfig, "kukan" | "lookbackHours">;
  now?: () => Date;
  /** Stop starting new events after this many ms (the function has a limit). */
  budgetMs?: number;
};

/** ADR-075: a dataset created already published has no `package.published`. */
export function isPublication(a: Activity): boolean {
  return (
    a.type === "package.published" ||
    (a.type === "package.created" && a.package.state === "active")
  );
}

/** An edit of a dataset that was published when it was made. */
function isUpdate(a: Activity): a is Activity & { user: { id: string } } {
  return (
    a.type === "package.updated" && a.package.state === "active" && !!a.user
  );
}

export async function sync(deps: SyncDeps): Promise<SyncResult> {
  const now = deps.now ?? (() => new Date());
  const started = now().getTime();
  const since = new Date(
    started - deps.config.lookbackHours * 3_600_000,
  ).toISOString();

  // The bridge's own KUKAN user (its extras writes are updates too): read
  // once per run, and only if there is an update to judge.
  let bridgeUser: Promise<string> | undefined;
  const bridgeUserId = () => {
    bridgeUser ??= deps.kukan.me().then((u) => u.id);
    return bridgeUser;
  };

  const outcomes: Outcome[] = [];
  const seen = new Set<string>();
  let page = await deps.kukan.activity({ since });
  for (;;) {
    for (const event of page.items) {
      let key: string;
      if (isPublication(event)) key = `publish:${event.package.id}`;
      else if (isUpdate(event)) {
        let own: boolean;
        try {
          own = event.user.id === (await bridgeUserId());
        } catch (e) {
          bridgeUser = undefined; // try again on the next update
          outcomes.push({
            event: "update",
            packageId: event.package.id,
            name: event.package.name,
            userId: event.user.id,
            status: "error",
            error: `who the bridge is (GET /users/me): ${errorText(e)}`,
          });
          continue;
        }
        if (own) continue;
        const period = updatePeriodOf(event.timestamp);
        key = `update:${event.package.id}:${event.user.id}:${period}`;
      } else continue;
      if (seen.has(key)) continue;
      if (
        deps.budgetMs !== undefined &&
        now().getTime() - started > deps.budgetMs
      )
        return { since, outcomes, truncated: true };
      seen.add(key);
      outcomes.push(await handle(deps, event));
    }
    if (!page.hasMore || !page.cursor) break;
    page = await deps.kukan.activity({ cursor: page.cursor });
  }
  return { since, outcomes, truncated: false };
}

function inOrg(
  ownerOrg: string | undefined,
  org: { id: string; name: string } | null,
) {
  return !ownerOrg || org?.id === ownerOrg || org?.name === ownerOrg;
}

type Base = Pick<Outcome, "event" | "packageId" | "name">;

async function handle(deps: SyncDeps, event: Activity): Promise<Outcome> {
  const base: Base = {
    event: isPublication(event) ? "publish" : "update",
    packageId: event.package.id,
    name: event.package.name,
  };
  const { ownerOrg } = deps.config.kukan;
  if (event.package.private) return { ...base, status: "skipped_private" };
  if (!inOrg(ownerOrg, event.organization))
    return { ...base, status: "skipped_other_org" };
  try {
    // The event may be old: act only on what the dataset is now.
    const pkg = await deps.kukan.getPackage(event.package.id);
    if (pkg?.state !== "active")
      return { ...base, status: "skipped_not_active" };
    if (pkg.private) return { ...base, status: "skipped_private" };
    if (!inOrg(ownerOrg, pkg.organization ?? null))
      return { ...base, status: "skipped_other_org" };
    const named = { ...base, name: pkg.name };
    return isUpdate(event)
      ? await handleUpdate(deps, named, pkg, event)
      : await handlePublication(deps, named, pkg);
  } catch (e) {
    return { ...base, status: "error", error: errorText(e) };
  }
}

async function handlePublication(
  deps: SyncDeps,
  base: Base,
  pkg: KukanPackage,
): Promise<Outcome> {
  const extras = pkg.extras ?? {};
  if (isPending(extras[EXTRAS_SHARE]))
    return { ...base, status: "pending_review" };
  // Done before: skip the identity and chain calls, so a week of old events
  // does not crowd out new ones.
  if (extras[EXTRAS_CONTRIBUTOR] && extras[EXTRAS_SHARE])
    return { ...base, status: "already_done" };
  if (!pkg.creatorUserId) return { ...base, status: "skipped_no_creator" };
  const userId = pkg.creatorUserId;
  const wallet = await deps.identity.walletOf(userId);
  if (!wallet) return { ...base, userId, status: "skipped_not_connected" };

  const slot: Slot = {
    taken: (x) => Boolean(x[EXTRAS_SHARE]),
    read: (x) => x[EXTRAS_SHARE],
    write: (x, v) => {
      if (v !== undefined)
        return { ...x, [EXTRAS_CONTRIBUTOR]: wallet, [EXTRAS_SHARE]: v };
      const { [EXTRAS_SHARE]: _, ...rest } = x;
      return rest;
    },
    claim: (nonce) => `pending:${nonce}`,
    done: (tx) => `${deps.chain.chainId}:${tx}`,
  };
  const out = await pay(deps, { ...base, userId }, pkg, wallet, slot, {
    amount: SHARE_ON_PUBLISH,
    already: Boolean(extras[EXTRAS_SHARE]),
  });

  // Credit even when the shares were short or failed (a claim already did).
  if (out.share === "sent") return out;
  try {
    await deps.kukan.updateExtras(pkg.id, (x) =>
      x[EXTRAS_CONTRIBUTOR] === wallet
        ? null
        : { ...x, [EXTRAS_CONTRIBUTOR]: wallet },
    );
  } catch (e) {
    const credit = `credit: ${errorText(e)}`;
    return {
      ...out,
      status: out.status === "insufficient_budget" ? out.status : "error",
      error: out.error ? `${out.error}; ${credit}` : credit,
    };
  }
  return out;
}

/** `toban_share_updates` as stored, ignoring anything that is not a map. */
function updatesOf(x: Extras): Record<string, unknown> {
  const v = x[EXTRAS_SHARE_UPDATES];
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/**
 * The period a `toban_share_updates` value covers: `<period>` once sent,
 * `pending:<period>:...` while claimed. An unreadable value is treated as
 * covering every period (never send twice; a human checks it).
 */
const PERIOD_VALUE = new RegExp(`^(?:pending:)?(${PERIOD_PATTERN})(?::|$)`);
function coveredPeriod(v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const m = PERIOD_VALUE.exec(String(v));
  return m ? m[1] : "\uffff";
}

const isPending = (v: unknown) =>
  typeof v === "string" && v.startsWith("pending:");

async function handleUpdate(
  deps: SyncDeps,
  base: Base,
  pkg: KukanPackage,
  event: Activity & { user: { id: string } },
): Promise<Outcome> {
  const userId = event.user.id;
  const period = updatePeriodOf(event.timestamp);
  const taken = (x: Extras) => {
    const covered = coveredPeriod(updatesOf(x)[userId]);
    return covered !== undefined && covered >= period;
  };
  const current = updatesOf(pkg.extras ?? {})[userId];
  if (taken(pkg.extras ?? {}))
    return {
      ...base,
      userId,
      status:
        isPending(current) && coveredPeriod(current) === period
          ? "pending_review"
          : "already_done",
    };
  const wallet = await deps.identity.walletOf(userId);
  if (!wallet) return { ...base, userId, status: "skipped_not_connected" };

  // What the claim replaced, put back if the send never happened.
  let before: unknown;
  const slot: Slot = {
    taken,
    read: (x) => updatesOf(x)[userId],
    write: (x, v) => {
      const { [userId]: old, ...others } = updatesOf(x);
      if (v === undefined)
        return {
          ...x,
          [EXTRAS_SHARE_UPDATES]:
            before === undefined ? others : { ...others, [userId]: before },
        };
      if (v.startsWith("pending:")) before = old;
      return { ...x, [EXTRAS_SHARE_UPDATES]: { ...others, [userId]: v } };
    },
    claim: (nonce) => `pending:${period}:${nonce}`,
    done: () => period,
  };
  return pay(deps, { ...base, userId }, pkg, wallet, slot, {
    amount: SHARE_ON_UPDATE,
    already: false,
  });
}

/** Where one contribution's claim lives in the dataset's extras. */
type Slot = {
  /** True when this contribution was paid, or is being paid. */
  taken(x: Extras): boolean;
  read(x: Extras): unknown;
  /** Writes `v`; `undefined` undoes the claim. */
  write(x: Extras, v: string | undefined): Extras;
  /** The claim value, from `<time>:<nonce>`. */
  claim(nonce: string): string;
  /** The value once sent. */
  done(tx: Hex): string;
};

/** Sends `amount` shares to `wallet` unless done before, and says what happened. */
async function pay(
  deps: SyncDeps,
  base: Base & { userId: string },
  pkg: KukanPackage,
  wallet: Address,
  slot: Slot,
  o: { amount: bigint; already: boolean },
): Promise<Outcome> {
  if (o.already) return { ...base, status: "done", share: "already" };
  if (wallet.toLowerCase() === deps.chain.bridge.toLowerCase())
    return { ...base, status: "done", share: "self" };
  const transfer: ShareTransfer = {
    to: wallet,
    amount: o.amount,
    data: `${deps.config.kukan.siteUrl}/dataset/${pkg.name}`,
  };
  try {
    const tx = await sendShare(deps, pkg.id, slot, transfer);
    if (!tx) return { ...base, status: "done", share: "already" };
    return {
      ...base,
      status: "done",
      share: "sent",
      amount: o.amount.toString(),
      shareTx: tx,
    };
  } catch (e) {
    if (e instanceof InsufficientBudget)
      return { ...base, status: "insufficient_budget", error: e.message };
    if (e instanceof SentButUnrecorded)
      return {
        ...base,
        status: "error",
        share: "sent",
        amount: o.amount.toString(),
        shareTx: e.tx,
        error: `share: ${e.message}`,
      };
    return {
      ...base,
      status: "error",
      share: "failed",
      error: `share: ${errorText(e)}`,
    };
  }
}

/** Sends the shares unless someone has; returns the tx, or null if already claimed. */
async function sendShare(
  deps: SyncDeps,
  packageId: string,
  slot: Slot,
  t: ShareTransfer,
): Promise<Hex | null> {
  // The bridge is the role's original wearer: it must keep at least 1.
  const balance = await deps.chain.shareBalance();
  if (balance <= t.amount)
    throw new InsufficientBudget(
      `the bridge holds ${balance} shares, needs ${t.amount} + 1 to keep`,
    );
  // A revert (e.g. a wallet that refuses ERC-1155) stops here, before any write.
  await deps.chain.checkTransfer(t);

  const claim = slot.claim(
    `${(deps.now?.() ?? new Date()).toISOString()}:${randomUUID()}`,
  );
  const written = await deps.kukan.updateExtras(packageId, (x) =>
    slot.taken(x) ? null : slot.write(x, claim),
  );
  if (!written) return null;
  const back = await deps.kukan.getPackage(packageId);
  if (slot.read(back?.extras ?? {}) !== claim) return null;

  let tx: Hex;
  try {
    tx = await deps.chain.transferShare(t);
  } catch (e) {
    if (e instanceof NotSentError)
      await deps.kukan.updateExtras(packageId, (x) =>
        slot.read(x) === claim ? slot.write(x, undefined) : null,
      );
    throw e;
  }
  try {
    await deps.kukan.updateExtras(packageId, (x) =>
      slot.write(x, slot.done(tx)),
    );
  } catch (e) {
    throw new SentButUnrecorded(tx, e);
  }
  return tx;
}
