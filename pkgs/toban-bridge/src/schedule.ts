/**
 * How often the Cron Trigger runs the sync (and so writes to the chain): a
 * 5-field cron expression in UTC. `cloudflare.config.ts` reads SYNC_SCHEDULE
 * from the environment of `cf deploy`, so changing it needs a redeploy. Keep
 * LOOKBACK_HOURS well above its interval.
 */

export const DEFAULT_SYNC_SCHEDULE = "*/15 * * * *";

/** minute, hour, day of month, month, day of week (0 = Sunday). */
const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
];

function validField(field: string, [min, max]: [number, number]): boolean {
  return field.split(",").every((part) => {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return false;
    const [, , from, to, step] = m;
    if (step !== undefined && Number(step) === 0) return false;
    if (from === undefined) return true;
    const a = Number(from);
    const b = to === undefined ? a : Number(to);
    return a >= min && b <= max && a <= b;
  });
}

export function syncSchedule(raw: string | undefined): string {
  const schedule = raw?.trim() || DEFAULT_SYNC_SCHEDULE;
  const fields = schedule.split(/\s+/);
  if (
    fields.length !== RANGES.length ||
    !fields.every((f, i) => validField(f, RANGES[i]))
  )
    throw new Error(
      `SYNC_SCHEDULE is not a 5-field cron expression: ${schedule}`,
    );
  return fields.join(" ");
}
