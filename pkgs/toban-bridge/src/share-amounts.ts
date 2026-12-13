/**
 * How many of the bridge's role shares (#66) each contribution earns. These
 * are constants on purpose: change them in a PR, so the change is reviewed.
 * Which role (SHARE_HAT_ID) and contract are settings (`src/config.ts`),
 * because they depend on the chain and the workspace.
 *
 * Shares are ERC-1155 units of the "データ管理者" role held by the bridge
 * (`HatsFractionTokenModule`, token id `getTokenId(SHARE_HAT_ID, bridge)`).
 * The admin issues the bridge's supply once (`mintInitialSupply`), so these
 * amounts decide how many contributions that supply pays for.
 *
 * PLACEHOLDERS (2026-12-13): the values are not decided yet (#66). They only
 * fix the ratio publish : update : usage = 10 : 1 : 0.5 for now.
 */

/** Creating and publishing a dataset, once per dataset (paid at publication). */
export const SHARE_ON_PUBLISH = 100n; // PLACEHOLDER

/** Updating a published dataset, at most once per user, dataset and period. */
export const SHARE_ON_UPDATE = 10n; // PLACEHOLDER

/** Usage (#58, next): per user who used the dataset in a period. Not used yet. */
export const SHARE_PER_USER = 5n; // PLACEHOLDER

/** Usage (#58, next): the most one dataset earns in a period. Not used yet. */
export const SHARE_USAGE_CAP = 100n; // PLACEHOLDER

/**
 * The period updates are counted in: calendar months in UTC (an update at
 * 2027-01-01 08:00 JST counts as December). An update earns shares only if
 * the user has none recorded for this dataset in this period or a later one.
 * To change it, change `SHARE_UPDATE_PERIOD`, `updatePeriodOf` and
 * `PERIOD_PATTERN` together: periods must sort as strings.
 */
export const SHARE_UPDATE_PERIOD = "month" as const;

/** A period as `updatePeriodOf` writes it (the sync parses stored values with it). */
export const PERIOD_PATTERN = "\\d{4}-\\d{2}";

/** The update period an activity timestamp falls in, e.g. "2026-12". */
export function updatePeriodOf(timestamp: string): string {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) throw new Error(`bad timestamp ${timestamp}`);
  return d.toISOString().slice(0, 7);
}
