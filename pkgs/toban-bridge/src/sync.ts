/**
 * One sync run (#56): read KUKAN's activity (ADR-075) of the last
 * `lookbackHours`, and for each dataset that was published — `package.published`,
 * or `package.created` already active — whose creator has connected a wallet,
 * give them the contributor role and (when configured) the per-dataset THX,
 * then credit them in the dataset's extras.
 *
 * Every step is idempotent, so runs may cover the same window again:
 * - the role: `isWearerOfHat` is read first;
 * - the THX: `extras.toban_thanks` is claimed with `pending:<time>:<nonce>`
 *   before sending (and read back) and set to `<chainId>:<txHash>` after; any
 *   value means "do not send". Only a send that never reached the chain
 *   removes the claim; otherwise `pending` stays for a human.
 * Runs should still not overlap (one cron, no manual run while it is on):
 * KUKAN's PUT has no compare-and-set, so the read-back narrows the race
 * between two runs to milliseconds but cannot close it.
 */

import { randomUUID } from "node:crypto";
import type { Address, Hex } from "viem";
import { type Chain, errorText, type MintThanks, NotSentError } from "./chain";
import type { SyncConfig } from "./config";
import type { IdentityClient } from "./identity";
import type { Activity, Extras, KukanClient } from "./kukan";

export const EXTRAS_CONTRIBUTOR = "toban_contributor";
export const EXTRAS_THANKS = "toban_thanks";
/** `<chainId>:<hatId>` once the creator is known to wear the contributor hat. */
export const EXTRAS_ROLE = "toban_role";

/** The THX was sent but `toban_thanks` could not be set to its tx: report the tx. */
class SentButUnrecorded extends Error {
  constructor(
    readonly tx: Hex,
    cause: unknown,
  ) {
    super(`sent ${tx}, but recording it failed: ${errorText(cause)}`);
  }
}

export type Outcome = {
  packageId: string;
  name: string;
  status:
    | "done"
    | "already_done"
    | "skipped_private"
    | "skipped_other_org"
    | "skipped_no_creator"
    | "skipped_not_connected"
    | "skipped_not_active"
    | "error";
  hat?: "minted" | "already" | "failed";
  hatTx?: Hex;
  thanks?: "sent" | "already" | "disabled" | "self" | "failed";
  thanksTx?: Hex;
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
  config: Pick<SyncConfig, "kukan" | "chain" | "thanks" | "lookbackHours">;
  now?: () => Date;
  /** Stop starting new datasets after this many ms (the function has a limit). */
  budgetMs?: number;
};

/** ADR-075: a dataset created already published has no `package.published`. */
export function isPublication(a: Activity): boolean {
  return (
    a.type === "package.published" ||
    (a.type === "package.created" && a.package.state === "active")
  );
}

export async function sync(deps: SyncDeps): Promise<SyncResult> {
  const now = deps.now ?? (() => new Date());
  const started = now().getTime();
  const since = new Date(
    started - deps.config.lookbackHours * 3_600_000,
  ).toISOString();

  const outcomes: Outcome[] = [];
  const seen = new Set<string>();
  let page = await deps.kukan.activity({ since });
  for (;;) {
    for (const event of page.items) {
      if (!isPublication(event) || seen.has(event.package.id)) continue;
      if (
        deps.budgetMs !== undefined &&
        now().getTime() - started > deps.budgetMs
      )
        return { since, outcomes, truncated: true };
      seen.add(event.package.id);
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

async function handle(deps: SyncDeps, event: Activity): Promise<Outcome> {
  const base = { packageId: event.package.id, name: event.package.name };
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
    const extras = pkg.extras ?? {};
    const thanks = deps.config.thanks;
    const role = `${deps.chain.chainId}:${deps.config.chain.contributorHatId}`;
    // Done before: skip the identity and chain calls, so a week of old
    // events does not crowd out new ones. A failed hat leaves no
    // `toban_role`, so it is tried again.
    if (
      extras[EXTRAS_CONTRIBUTOR] &&
      extras[EXTRAS_ROLE] === role &&
      (!thanks || extras[EXTRAS_THANKS])
    )
      return { ...base, status: "already_done" };
    if (!pkg.creatorUserId) return { ...base, status: "skipped_no_creator" };
    const wallet = await deps.identity.walletOf(pkg.creatorUserId);
    if (!wallet) return { ...base, status: "skipped_not_connected" };

    const out: Outcome = { ...base, name: pkg.name, status: "done" };
    const errors: string[] = [];
    // A failed role does not hold back the THX and the credit.
    const hatId = deps.config.chain.contributorHatId;
    try {
      if (await deps.chain.isWearerOfHat(wallet, hatId)) out.hat = "already";
      else {
        out.hatTx = await deps.chain.mintHat(hatId, wallet);
        out.hat = "minted";
      }
    } catch (e) {
      out.hat = "failed";
      errors.push(`hat: ${errorText(e)}`);
    }

    if (!thanks) out.thanks = "disabled";
    else if (extras[EXTRAS_THANKS]) out.thanks = "already";
    else if (sameAddress(wallet, thanks.from, deps.chain.bridge))
      out.thanks = "self";
    else {
      const mint: MintThanks = {
        token: thanks.tokenAddress,
        from: thanks.from,
        to: wallet,
        value: thanks.amount,
        relatedRoles: thanks.fromHatIds.map((hatId) => ({
          hatId,
          wearer: thanks.from,
        })),
        data: `${deps.config.kukan.siteUrl}/dataset/${pkg.name}`,
      };
      try {
        const sent = await sendThanks(deps, pkg.id, wallet, mint);
        out.thanks = sent ? "sent" : "already";
        if (sent) out.thanksTx = sent;
      } catch (e) {
        if (e instanceof SentButUnrecorded) {
          out.thanks = "sent";
          out.thanksTx = e.tx;
        } else out.thanks = "failed";
        errors.push(`thanks: ${errorText(e)}`);
      }
    }

    // Credit even when the THX is off or failed; record the role only once it is worn.
    const credit: Extras = { [EXTRAS_CONTRIBUTOR]: wallet };
    if (out.hat !== "failed") credit[EXTRAS_ROLE] = role;
    await deps.kukan.updateExtras(pkg.id, (x) =>
      Object.entries(credit).every(([k, v]) => x[k] === v)
        ? null
        : { ...x, ...credit },
    );
    if (errors.length)
      return { ...out, status: "error", error: errors.join("; ") };
    return out;
  } catch (e) {
    return { ...base, status: "error", error: errorText(e) };
  }
}

/** Sends the dataset's THX unless someone has; returns its tx, or null if already claimed. */
async function sendThanks(
  deps: SyncDeps,
  packageId: string,
  wallet: Address,
  mint: MintThanks,
): Promise<Hex | null> {
  // A revert (allowance used up, wrong roles) stops here, before any write.
  await deps.chain.checkThanks(mint);

  const claim = `pending:${(deps.now?.() ?? new Date()).toISOString()}:${randomUUID()}`;
  const written = await deps.kukan.updateExtras(packageId, (x) =>
    x[EXTRAS_THANKS]
      ? null
      : { ...x, [EXTRAS_CONTRIBUTOR]: wallet, [EXTRAS_THANKS]: claim },
  );
  if (!written) return null;
  const back = await deps.kukan.getPackage(packageId);
  if (back?.extras?.[EXTRAS_THANKS] !== claim) return null;

  let tx: Hex;
  try {
    tx = await deps.chain.mintThanks(mint);
  } catch (e) {
    if (e instanceof NotSentError)
      await deps.kukan.updateExtras(packageId, (x) => {
        if (x[EXTRAS_THANKS] !== claim) return null;
        const { [EXTRAS_THANKS]: _, ...rest }: Extras = x;
        return rest;
      });
    throw e;
  }
  try {
    await deps.kukan.updateExtras(packageId, (x) => ({
      ...x,
      [EXTRAS_THANKS]: `${deps.chain.chainId}:${tx}`,
    }));
  } catch (e) {
    throw new SentButUnrecorded(tx, e);
  }
  return tx;
}

function sameAddress(a: Address, ...others: Address[]) {
  return others.some((b) => a.toLowerCase() === b.toLowerCase());
}
