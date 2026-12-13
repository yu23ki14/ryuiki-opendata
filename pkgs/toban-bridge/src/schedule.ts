/**
 * How often the Cron Trigger runs the sync (and so writes to the chain): a
 * 5-field cron expression in UTC. `cloudflare.config.ts` reads SYNC_SCHEDULE
 * from the environment of `cf deploy`, so changing it needs a redeploy. Keep
 * LOOKBACK_HOURS well above its interval.
 */

export const DEFAULT_SYNC_SCHEDULE = "*/15 * * * *";

export function syncSchedule(raw: string | undefined): string {
  const schedule = raw?.trim() || DEFAULT_SYNC_SCHEDULE;
  if (!/^\S+( \S+){4}$/.test(schedule) || /[^0-9*/,\- ]/.test(schedule))
    throw new Error(
      `SYNC_SCHEDULE is not a 5-field cron expression: ${schedule}`,
    );
  return schedule;
}
