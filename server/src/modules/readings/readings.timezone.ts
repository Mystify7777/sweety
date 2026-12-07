/**
 * Time zone support for the "no future dates" rule.
 *
 * A reading's date is a plain calendar date and is stored without any time
 * zone. A time zone is only needed to answer one question: "what is today's
 * calendar date for this user right now?". The answer is compared with the
 * submitted date as `YYYY-MM-DD` strings, so no Date arithmetic can shift it.
 */

/** Optional request header carrying the client's IANA time zone. */
export const TIME_ZONE_HEADER = "X-Timezone";

/**
 * TEMPORARY MVP ASSUMPTION: clients that do not send `X-Timezone` are treated
 * as being in India. UTC would wrongly reject a reading dated "today" for
 * hours every morning, because India is ahead of UTC. Change this constant
 * (or replace it with a per-user setting) if the user base is elsewhere.
 */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

export const TIME_ZONE_MESSAGE = `${TIME_ZONE_HEADER} must be a valid IANA time zone, for example Asia/Kolkata.`;

// IANA identifiers only: "Area/Location" or a bare name such as "UTC".
// This also rejects numeric offsets like "+05:30", which Intl may accept.
const IANA_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;

export function isValidTimeZone(value: string): boolean {
  if (value.length > 64 || !IANA_PATTERN.test(value)) return false;

  try {
    // Throws RangeError for identifiers the runtime does not know.
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Today's calendar date (`YYYY-MM-DD`) in `timeZone` at the instant `now`. */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const part = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";

  return `${part("year")}-${part("month")}-${part("day")}`;
}
