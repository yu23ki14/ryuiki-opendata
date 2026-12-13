/**
 * One sync run (#56): read KUKAN's `package.published` activity of the last
 * `lookbackHours`, and for each dataset whose creator has connected a wallet,
 * give them the contributor role and (when configured) the per-dataset THX,
 * then credit them in the dataset's extras.
 *
 * Every step is idempotent, so runs may overlap the same window:
 * - the role: `isWearerOfHat` is read first;
 * - the THX: `extras.toban_thanks` is set to `pending:<time>` before sending
 *   and to `<chainId>:<txHash>` after; any value means "do not send". When the
 *   send fails before it reached the chain the marker is cleared to retry next
 *   run; when it may have reached the chain, `pending` stays for a human.
 */

import type { Address, Hex } from "viem";
import type { Chain } from "./chain";
import { NotSentError } from "./chain";
import type { SyncConfig } from "./config";
import type { IdentityClient } from "./identity";
import type { Activity, KukanClient } from "./kukan";

export const EXTRAS_CONTRIBUTOR = "toban_contributor";
export const EXTRAS_THANKS = "toban_thanks";

export type Outcome = {
  packageId: string;
  name: string;
  status:
    | "done"
    | "skipped_private"
    | "skipped_other_org"
    | "skipped_no_creator"
    | "skipped_not_connected"
    | "skipped_not_active"
    | "error";
  hat?: "minted" | "already";
  hatTx?: Hex;
  thanks?: "sent" | "already" | "disabled" | "self";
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

export async function sync(deps: SyncDeps): Promise<SyncResult> {
  const now = deps.now ?? (() => new Date());
  const started = now().getTime();
  const since = new Date(
    started - deps.config.lookbackHours * 3_600_000,
  ).toISOString();

  const outcomes: Outcome[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await deps.kukan.activity({
      since,
      types: ["package.published"],
      cursor,
    });
    for (const event of page.items) {
      if (seen.has(event.objectId)) continue;
      if (
        deps.budgetMs !== undefined &&
        now().getTime() - started > deps.budgetMs
      )
        return { since, outcomes, truncated: true };
      seen.add(event.objectId);
      outcomes.push(await handle(deps, event));
    }
    cursor = page.nextCursor;
  } while (cursor);
  return { since, outcomes, truncated: false };
}

async function handle(deps: SyncDeps, event: Activity): Promise<Outcome> {
  const base = { packageId: event.objectId, name: event.data.name };
  const { ownerOrg } = deps.config.kukan;
  if (event.data.private) return { ...base, status: "skipped_private" };
  if (ownerOrg && event.data.ownerOrg !== ownerOrg)
    return { ...base, status: "skipped_other_org" };
  const creator = event.data.creatorUserId;
  if (!creator) return { ...base, status: "skipped_no_creator" };
  try {
    const wallet = await deps.identity.walletOf(creator);
    if (!wallet) return { ...base, status: "skipped_not_connected" };
    // The event may be old: act only on what the dataset is now.
    const pkg = await deps.kukan.getPackage(event.objectId);
    if (pkg.state !== "active")
      return { ...base, status: "skipped_not_active" };
    if (pkg.private) return { ...base, status: "skipped_private" };
    if (ownerOrg && pkg.ownerOrg !== ownerOrg)
      return { ...base, status: "skipped_other_org" };

    const out: Outcome = { ...base, name: pkg.name, status: "done" };
    const hatId = deps.config.chain.contributorHatId;
    if (await deps.chain.isWearerOfHat(wallet, hatId)) out.hat = "already";
    else {
      out.hatTx = await deps.chain.mintHat(hatId, wallet);
      out.hat = "minted";
    }

    const extras = pkg.extras ?? {};
    const thanks = deps.config.thanks;
    if (!thanks) out.thanks = "disabled";
    else if (extras[EXTRAS_THANKS]) out.thanks = "already";
    else if (sameAddress(wallet, thanks.from, deps.chain.bridge))
      out.thanks = "self";
    else {
      await deps.kukan.mergeExtras(pkg.id, {
        [EXTRAS_CONTRIBUTOR]: wallet,
        [EXTRAS_THANKS]: `pending:${(deps.now?.() ?? new Date()).toISOString()}`,
      });
      let tx: Hex;
      try {
        tx = await deps.chain.mintThanks({
          token: thanks.tokenAddress,
          from: thanks.from,
          to: wallet,
          value: thanks.amount,
          relatedRoles: thanks.fromHatIds.map((hatId) => ({
            hatId,
            wearer: thanks.from,
          })),
          data: `${deps.config.kukan.siteUrl}/dataset/${pkg.name}`,
        });
      } catch (e) {
        if (e instanceof NotSentError)
          await deps.kukan.mergeExtras(pkg.id, { [EXTRAS_THANKS]: null });
        throw e;
      }
      await deps.kukan.mergeExtras(pkg.id, {
        [EXTRAS_THANKS]: `${deps.chain.chainId}:${tx}`,
      });
      out.thanks = "sent";
      out.thanksTx = tx;
      return out;
    }

    if (extras[EXTRAS_CONTRIBUTOR] !== wallet)
      await deps.kukan.mergeExtras(pkg.id, { [EXTRAS_CONTRIBUTOR]: wallet });
    return out;
  } catch (e) {
    return {
      ...base,
      status: "error",
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

function sameAddress(a: Address, ...others: Address[]) {
  return others.some((b) => a.toLowerCase() === b.toLowerCase());
}
