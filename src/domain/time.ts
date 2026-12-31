/**
 * Simulated-clock time helpers.
 *
 * Every policy, retry-spacing, dispatcher and "Advance 3 days" decision takes
 * the current time as an explicit ISO-8601 UTC string. Nothing in this module
 * reads the real clock: callers inject the value (see `sim_clock` table).
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** True when `value` is a string that parses to a valid date. */
export function isValidIso(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value));
}

/** Parse an ISO string to epoch milliseconds; throws on invalid input. */
export function parseIso(value: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid ISO-8601 timestamp: ${JSON.stringify(value)}`);
  }
  return ms;
}

/** Canonical ISO-8601 UTC representation used everywhere timestamps are stored. */
export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

export function plusMinutes(iso: string, minutes: number): string {
  return toIso(parseIso(iso) + minutes * MINUTE_MS);
}

export function plusHours(iso: string, hours: number): string {
  return toIso(parseIso(iso) + hours * HOUR_MS);
}

export function plusDays(iso: string, days: number): string {
  return toIso(parseIso(iso) + days * DAY_MS);
}

/** Whole hours between two ISO timestamps (b - a). */
export function hoursBetween(a: string, b: string): number {
  return (parseIso(b) - parseIso(a)) / HOUR_MS;
}

/** Whole days between two ISO timestamps (b - a), rounded down. */
export function daysBetween(a: string, b: string): number {
  return Math.floor((parseIso(b) - parseIso(a)) / DAY_MS);
}

/**
 * Subtract calendar months in UTC, clamping the day to the end of the target
 * month (Jan 31 minus 1 month = Dec 31, Mar 31 minus 1 month = Feb 28/29).
 */
export function minusMonthsUtc(iso: string, months: number): string {
  const date = new Date(parseIso(iso));
  const day = date.getUTCDate();
  const targetMonthIndex = date.getUTCMonth() - months;
  // Move to the first of the target month, clamp the day, then restore the time of day.
  const firstOfTarget = Date.UTC(
    date.getUTCFullYear(),
    targetMonthIndex,
    1,
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  );
  const daysInTargetMonth = new Date(Date.UTC(date.getUTCFullYear(), targetMonthIndex + 1, 0)).getUTCDate();
  return toIso(firstOfTarget + (Math.min(day, daysInTargetMonth) - 1) * DAY_MS);
}

/** True when `earlierIso` falls within the last `months` calendar months before `nowIso`. */
export function isWithinLastMonths(earlierIso: string, nowIso: string, months: number): boolean {
  const earlier = parseIso(earlierIso);
  const cutoff = parseIso(minusMonthsUtc(nowIso, months));
  return earlier > cutoff && earlier <= parseIso(nowIso);
}
