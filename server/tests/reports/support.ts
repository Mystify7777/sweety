import request from "supertest";
import { vi } from "vitest";

import app from "../../src/app.js";
import { bearer } from "../helpers/auth.js";
import { fakePrisma } from "../helpers/fake-prisma.js";

export { fakePrisma };
export {
  AUTH_REQUIRED,
  TIME_ZONE,
  addDays,
  deleteAccount,
  expectBadRequest,
  expectNoInternals,
  expectSuccess,
  makeActor,
  readingStore,
  seedReading,
  validReading,
  apiFor as readingsApiFor,
} from "../readings/support.js";
export type { Actor, Slot } from "../readings/support.js";

// ===========================================================================
// CONTRACT
//
//   GET /api/reports      (Bearer token; optional X-Timezone, default Asia/Kolkata)
//     -> 200 { success: true, message, data: { timezone, today, monthToDate, previousMonth } }
//   each period: { from, to, highest, lowest, average, count }
//     today          the current calendar day in the client's zone
//     monthToDate    the 1st of that month through today
//     previousMonth  the whole month before it (December when today is in January)
//   empty period: highest, lowest and average are null and count is 0.
//   average: mean rounded to one decimal place, half up.
//   The only query parameter is `date` (YYYY-MM-DD, a real day on or after
//   1900-01-01, not in the future in the client's zone); any other parameter is a
//   400, as on the readings list. With `date` the periods are anchored on it and
//   the response gains `date` and `today.readings` (see selected-date.test.ts).
//   Responses carry Cache-Control: no-store.
// ===========================================================================

export const REPORTS_PATH = "/api/reports";

export const PERIOD_KEYS = ["today", "monthToDate", "previousMonth"] as const;

export interface Stats {
  highest: number | null;
  lowest: number | null;
  average: number | null;
  count: number;
}

export const EMPTY: Stats = { highest: null, lowest: null, average: null, count: 0 };

/** A period as the API must return it. */
export const period = (from: string, to: string, stats: Stats = EMPTY) => ({ from, to, ...stats });

export function reportsFor(token?: string) {
  const build = (timeZone?: string, query: Record<string, string | string[]> = {}) => {
    let req = request(app).get(REPORTS_PATH).query(query);
    if (token !== undefined) req = req.set("Authorization", bearer(token));
    if (timeZone !== undefined) req = req.set("X-Timezone", timeZone);
    return req;
  };
  return { get: build };
}

/**
 * Freeze `Date` (and only `Date`, so the HTTP stack keeps running) at an
 * instant. Create actors AFTER freezing so their tokens are valid at that
 * instant. Undo with `restoreClock`.
 */
export function freezeClock(iso: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
}

export const restoreClock = () => vi.useRealTimers();

/** Every Prisma reading operation the handler invoked, by name. */
export function readingCalls(): Record<string, number> {
  return Object.fromEntries(
    Object.entries(fakePrisma.reading).map(([name, fn]) => [name, (fn as { mock: { calls: unknown[] } }).mock.calls.length]),
  );
}
