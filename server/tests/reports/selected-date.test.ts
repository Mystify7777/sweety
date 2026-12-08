import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import app from "../../src/app.js";
import { bearer } from "../helpers/auth.js";
import {
  EMPTY,
  REPORTS_PATH,
  TIME_ZONE,
  deleteAccount,
  expectBadRequest,
  expectNoInternals,
  expectSuccess,
  fakePrisma,
  freezeClock,
  makeActor,
  period,
  readingCalls,
  readingStore,
  reportsFor,
  restoreClock,
  seedReading,
  type Slot,
} from "./support.js";

/**
 * GET /api/reports?date=YYYY-MM-DD: the same three periods, anchored on a
 * selected day instead of today.
 *   today          that day (and its readings, morning first)
 *   monthToDate    the 1st of that day's month through that day
 *   previousMonth  the whole calendar month before that day's month
 * Without `date` the response is exactly the one the other report tests pin.
 */

afterEach(() => {
  restoreClock();
  vi.unstubAllEnvs();
});

// 07 Dec 2026, 15:30 in Asia/Kolkata (the default zone); the day is the same in UTC.
const NOW = "2026-12-07T10:00:00Z";
const DATE_MESSAGE = "Date must be a valid calendar date in YYYY-MM-DD format.";
const FUTURE_MESSAGE = "Date must not be in the future.";
const QUERY_MESSAGE = "Invalid query parameters.";

const get = (token: string, date: string, timeZone?: string) => reportsFor(token).get(timeZone, { date });

describe("the report for a selected date", () => {
  /**
   * One user with readings in, just outside, and far from every period of the
   * selected date 2026-12-03. Figures are worked out by hand:
   *   day            60, 180, 120                  -> 3 readings, avg 120
   *   month to date  200, 90, 60, 180, 120         -> 5 readings, sum 650, avg 130
   *   previous month 130, 250, 100                 -> 3 readings, sum 480, avg 160
   */
  const arrange = () => {
    const alice = makeActor("Alice");
    const rows: Array<[string, Slot, number]> = [
      // Inserted out of order on purpose: the day's readings must come back morning first.
      ["2026-12-03", "AFTER_DINNER", 120],
      ["2026-12-03", "MORNING", 60],
      ["2026-12-03", "AFTER_LUNCH", 180],
      ["2026-12-01", "AFTER_DINNER", 200], // first day of the month (inclusive)
      ["2026-12-02", "MORNING", 90],
      ["2026-11-30", "AFTER_DINNER", 130], // last day of the previous month (inclusive)
      ["2026-11-15", "MORNING", 250],
      ["2026-11-01", "MORNING", 100], // first day of the previous month (inclusive)
      // Just outside every period; each would change a figure if it leaked in.
      ["2026-12-04", "MORNING", 41], // the day after the selected date
      ["2026-12-07", "MORNING", 599], // today, which is not the selected date
      ["2026-10-31", "AFTER_DINNER", 598], // the day before the previous month
    ];
    for (const [date, slot, value] of rows) seedReading(alice, { date, slot, value });
    return alice;
  };

  it("summarises the day, month to date and previous month of the selected date", async () => {
    freezeClock(NOW);
    const alice = arrange();

    const res = await get(alice.token, "2026-12-03");

    expectSuccess(res);
    const { today, ...rest } = res.body.data;
    expect(rest).toEqual({
      timezone: "Asia/Kolkata",
      date: "2026-12-03",
      monthToDate: period("2026-12-01", "2026-12-03", { highest: 200, lowest: 60, average: 130, count: 5 }),
      previousMonth: period("2026-11-01", "2026-11-30", { highest: 250, lowest: 100, average: 160, count: 3 }),
    });
    const { readings, ...summary } = today;
    expect(summary).toEqual(period("2026-12-03", "2026-12-03", { highest: 180, lowest: 60, average: 120, count: 3 }));
    expect(readings.map((r: { slot: string; value: number }) => [r.slot, r.value])).toEqual([
      ["MORNING", 60],
      ["AFTER_LUNCH", 180],
      ["AFTER_DINNER", 120],
    ]);
  });

  it("returns the readings of the selected date, and only those, in their public shape", async () => {
    freezeClock(NOW);
    const alice = arrange();

    const { readings } = (await get(alice.token, "2026-12-03")).body.data.today;

    expect(readings).toHaveLength(3);
    for (const reading of readings) {
      expect(Object.keys(reading).sort()).toEqual(["createdAt", "date", "id", "slot", "updatedAt", "value"]);
      expect(reading.date).toBe("2026-12-03");
    }
  });

  it("anchors every period on the selected date, not on today", async () => {
    freezeClock(NOW);
    const alice = arrange();

    const { today, monthToDate, previousMonth } = (await get(alice.token, "2026-11-20")).body.data;

    // Nov 20 has nothing; month to date is Nov 1-20; the previous month is October.
    expect(today).toEqual({ ...period("2026-11-20", "2026-11-20"), readings: [] });
    expect(monthToDate).toEqual(period("2026-11-01", "2026-11-20", { highest: 250, lowest: 100, average: 175, count: 2 }));
    expect(previousMonth).toEqual(period("2026-10-01", "2026-10-31", { highest: 598, lowest: 598, average: 598, count: 1 }));
  });

  it("gives the same figures as the default report when the selected date is today", async () => {
    freezeClock(NOW);
    const alice = arrange();

    const byDefault = (await reportsFor(alice.token).get()).body.data;
    const selected = (await get(alice.token, "2026-12-07")).body.data;

    expect(selected.date).toBe("2026-12-07");
    expect(selected.timezone).toBe(byDefault.timezone);
    const { readings, ...today } = selected.today;
    expect(today).toEqual(byDefault.today);
    expect(readings.map((r: { value: number }) => r.value)).toEqual([599]);
    expect(selected.monthToDate).toEqual(byDefault.monthToDate);
    expect(selected.previousMonth).toEqual(byDefault.previousMonth);
  });

  it("exposes highest, lowest, average and count for every period", async () => {
    freezeClock(NOW);
    const alice = arrange();

    const data = (await get(alice.token, "2026-12-03")).body.data;

    expect(Object.keys(data).sort()).toEqual(["date", "monthToDate", "previousMonth", "timezone", "today"]);
    const figures = ["average", "count", "from", "highest", "lowest", "to"];
    expect(Object.keys(data.monthToDate).sort()).toEqual(figures);
    expect(Object.keys(data.previousMonth).sort()).toEqual(figures);
    expect(Object.keys(data.today).sort()).toEqual([...figures, "readings"].sort());
  });

  it("a day with no readings has null figures, a zero count and an empty list", async () => {
    freezeClock(NOW);
    const alice = arrange();

    const { today, monthToDate } = (await get(alice.token, "2026-12-05")).body.data;

    expect(today).toEqual({ ...period("2026-12-05", "2026-12-05", EMPTY), readings: [] });
    // Dec 1 (200), Dec 2 (90), the three on Dec 3, and Dec 4 (41) fall in Dec 1-5.
    expect(monthToDate).toMatchObject({ from: "2026-12-01", to: "2026-12-05", count: 6, highest: 200, lowest: 41 });
  });

  it("a user with no readings at all gets empty periods and no error", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    const res = await get(alice.token, "2026-12-03");

    expectSuccess(res);
    expect(res.body.data).toEqual({
      timezone: "Asia/Kolkata",
      date: "2026-12-03",
      today: { ...period("2026-12-03", "2026-12-03", EMPTY), readings: [] },
      monthToDate: period("2026-12-01", "2026-12-03", EMPTY),
      previousMonth: period("2026-11-01", "2026-11-30", EMPTY),
    });
  });

  it("rounds the average of a day to one decimal place, half up", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    const slots: Slot[] = ["MORNING", "AFTER_BREAKFAST", "AFTER_LUNCH", "AFTER_DINNER"];
    [101, 102, 103, 104].forEach((value, i) => seedReading(alice, { date: "2026-12-02", slot: slots[i]!, value }));

    const { today } = (await get(alice.token, "2026-12-02")).body.data;

    expect(today).toMatchObject({ highest: 104, lowest: 101, average: 102.5, count: 4 });
  });

  it("a token whose account no longer exists gets empty reports, not an error", async () => {
    freezeClock(NOW);
    const ghost = makeActor("Ghost");
    seedReading(ghost, { date: "2026-12-03", value: 100 });
    deleteAccount(ghost);

    const res = await get(ghost.token, "2026-12-03");

    expectSuccess(res);
    expect(res.body.data.today).toMatchObject({ ...EMPTY, readings: [] });
  });
});

describe("month boundaries of the selected date", () => {
  // [selected date, month to date from, previous month from, previous month to]
  it.each([
    ["2026-12-01", "2026-12-01", "2026-11-01", "2026-11-30"], // first of the month: one-day month to date
    ["2026-12-31", "2026-12-01", "2026-11-01", "2026-11-30"], // last of a 31-day month
    ["2026-01-15", "2026-01-01", "2025-12-01", "2025-12-31"], // January looks back to December
    ["2026-03-31", "2026-03-01", "2026-02-01", "2026-02-28"], // after a short February
    ["2024-03-31", "2024-03-01", "2024-02-01", "2024-02-29"], // after a leap February
    ["2024-02-29", "2024-02-01", "2024-01-01", "2024-01-31"], // the leap day itself
    ["2026-05-31", "2026-05-01", "2026-04-01", "2026-04-30"], // after a 30-day month
    ["1900-01-01", "1900-01-01", "1899-12-01", "1899-12-31"], // the earliest accepted day
  ])("%s", async (selected, mtdFrom, previousFrom, previousTo) => {
    freezeClock("2030-01-01T12:00:00Z"); // after every date in the table
    const alice = makeActor("Alice");

    const res = await get(alice.token, selected);

    expectSuccess(res);
    expect(res.body.data.today).toMatchObject({ from: selected, to: selected });
    expect(res.body.data.monthToDate).toEqual(period(mtdFrom, selected));
    expect(res.body.data.previousMonth).toEqual(period(previousFrom, previousTo));
  });
});

describe("validating the date", () => {
  it.each([
    ["an impossible day", "2026-02-30"],
    ["a day 31 of a 30-day month", "2026-04-31"],
    ["a non-leap Feb 29", "2026-02-29"],
    ["month 13", "2026-13-01"],
    ["month 00", "2026-00-10"],
    ["unpadded parts", "2026-1-5"],
    ["compact digits", "20261203"],
    ["US format", "12/03/2026"],
    ["a timestamp", "2026-12-03T00:00:00Z"],
    ["an offset timestamp", "2026-12-03T10:00:00+05:30"],
    ["a space instead of the T", "2026-12-03 00:00:00"],
    ["surrounding whitespace", " 2026-12-03"],
    ["an empty value", ""],
    ["a word", "yesterday"],
    ["the day before the earliest accepted day", "1899-12-31"],
    ["year 0001", "0001-01-01"],
  ])("rejects %s with 400 and does not touch the database", async (_label, date) => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    const res = await get(alice.token, date);

    expectBadRequest(res);
    expect(res.body).toEqual({ success: false, message: DATE_MESSAGE });
    expectNoInternals(res.body);
    expect(Object.values(readingCalls()).every((calls) => calls === 0)).toBe(true);
  });

  it("rejects a repeated date parameter", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    const res = await request(app)
      .get(`${REPORTS_PATH}?date=2026-12-01&date=2026-12-02`)
      .set("Authorization", bearer(alice.token));

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: DATE_MESSAGE });
  });

  it("rejects an array-style date parameter as an unknown parameter", async () => {
    const alice = makeActor("Alice");

    const res = await request(app)
      .get(`${REPORTS_PATH}?date[]=2026-12-01`)
      .set("Authorization", bearer(alice.token));

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: QUERY_MESSAGE });
  });

  it.each([
    ["from", "2026-12-01"],
    ["to", "2026-12-07"],
    ["month", "2026-11"],
    ["userId", "anything"],
    ["timezone", "UTC"],
  ])("still refuses the unsupported parameter %s next to a valid date", async (key, value) => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    const res = await reportsFor(alice.token).get(undefined, { date: "2026-12-03", [key]: value });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: QUERY_MESSAGE });
  });

  it("reports an unknown parameter before a bad date", async () => {
    const alice = makeActor("Alice");

    const res = await reportsFor(alice.token).get(undefined, { date: "nope", from: "2026-12-01" });

    expect(res.body).toEqual({ success: false, message: QUERY_MESSAGE });
  });
});

describe("future dates", () => {
  it("accepts today and earlier, and rejects tomorrow, in the default zone", async () => {
    freezeClock(NOW); // Kolkata: 7 Dec
    const alice = makeActor("Alice");

    expectSuccess(await get(alice.token, "2026-12-07"));
    expectSuccess(await get(alice.token, "2026-12-06"));
    const tomorrow = await get(alice.token, "2026-12-08");
    expectBadRequest(tomorrow);
    expect(tomorrow.body).toEqual({ success: false, message: FUTURE_MESSAGE });
  });

  it.each(["2026-12-09", "2027-01-01", "2999-12-31", "9999-12-31"])("rejects %s", async (date) => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    const res = await get(alice.token, date);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: FUTURE_MESSAGE });
    expect(Object.values(readingCalls()).every((calls) => calls === 0)).toBe(true);
  });

  it("flips at midnight in the client's zone, not at UTC midnight", async () => {
    const alice = makeActor("Alice");

    freezeClock("2026-12-06T18:29:59Z"); // Kolkata 23:59:59 on 6 Dec
    expectBadRequest(await get(alice.token, "2026-12-07"));

    freezeClock("2026-12-06T18:30:00Z"); // Kolkata 00:00:00 on 7 Dec
    expectSuccess(await get(alice.token, "2026-12-07"));
  });

  it("is judged in the zone named by X-Timezone", async () => {
    // 20:00 UTC on 6 Dec: Kiritimati 7 Dec 10:00 | Kolkata 7 Dec 01:30 | UTC 6 Dec | Los Angeles 6 Dec 12:00
    freezeClock("2026-12-06T20:00:00Z");
    const alice = makeActor("Alice");

    expectSuccess(await get(alice.token, "2026-12-07")); // default zone, Kolkata
    expectSuccess(await get(alice.token, "2026-12-07", "Pacific/Kiritimati"));
    for (const zone of ["UTC", "America/Los_Angeles", "Pacific/Pago_Pago"]) {
      const res = await get(alice.token, "2026-12-07", zone);
      expect(res.status, zone).toBe(400);
      expect(res.body.message, zone).toBe(FUTURE_MESSAGE);
    }
    for (const zone of ["UTC", "America/Los_Angeles", "Pacific/Pago_Pago", "Pacific/Kiritimati"]) {
      expectSuccess(await get(alice.token, "2026-12-06", zone));
    }
  });

  it("reports the zone it used", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    expect((await get(alice.token, "2026-12-03", "America/New_York")).body.data.timezone).toBe("America/New_York");
    expect((await get(alice.token, "2026-12-03")).body.data.timezone).toBe(TIME_ZONE.default);
  });

  it("is not affected by the time zone of the server process", async () => {
    freezeClock("2026-12-06T20:00:00Z");
    const alice = makeActor("Alice");
    seedReading(alice, { date: "2026-12-06", value: 111 });
    seedReading(alice, { date: "2026-12-07", value: 222 });
    const bodies: unknown[] = [];

    for (const zone of ["UTC", "Asia/Kolkata", "Pacific/Kiritimati", "Pacific/Pago_Pago", "America/Los_Angeles"]) {
      vi.stubEnv("TZ", zone);
      const res = await get(alice.token, "2026-12-07");
      expectSuccess(res);
      bodies.push(res.body.data);
    }

    for (const body of bodies) expect(body).toEqual(bodies[0]);
    expect((bodies[0] as { today: { count: number } }).today.count).toBe(1);
  });
});

describe("X-Timezone with a selected date", () => {
  it("rejects an invalid zone with the readings API's message", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    const res = await get(alice.token, "2026-12-03", "Not/AZone");

    expectBadRequest(res);
    expect(res.body.message).toContain("IANA");
  });

  it("reports a bad date before a bad zone", async () => {
    const alice = makeActor("Alice");

    const res = await get(alice.token, "2026-02-30", "Not/AZone");

    expect(res.body).toEqual({ success: false, message: DATE_MESSAGE });
  });
});

describe("ownership", () => {
  it("never counts or returns another user's readings", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(alice, { date: "2026-12-03", slot: "MORNING", value: 100 });
    seedReading(bob, { date: "2026-12-03", slot: "AFTER_LUNCH", value: 321 });
    seedReading(bob, { date: "2026-12-01", slot: "MORNING", value: 322 });
    seedReading(bob, { date: "2026-11-10", slot: "MORNING", value: 323 });

    const res = await get(alice.token, "2026-12-03");

    const { today, monthToDate, previousMonth } = res.body.data;
    expect(today).toMatchObject({ count: 1, highest: 100, lowest: 100 });
    expect(today.readings).toHaveLength(1);
    expect(monthToDate).toMatchObject({ count: 1, highest: 100 });
    expect(previousMonth).toMatchObject(EMPTY);
    expect(JSON.stringify(res.body)).not.toMatch(/32[123]/);
    expect(JSON.stringify(res.body)).not.toContain(bob.user.id);
    expect(JSON.stringify(res.body)).not.toContain(alice.user.id);
  });

  it("scopes every database query to the authenticated user", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(alice, { date: "2026-12-03" });
    seedReading(bob, { date: "2026-12-03" });

    type Call = [{ where: { userId?: string } }];
    const owners = (operation: "aggregate" | "findMany" | "count") =>
      (fakePrisma.reading[operation].mock.calls as Call[]).map(([args]) => args.where.userId);

    await get(alice.token, "2026-12-03");
    const aliceQueries = { aggregate: owners("aggregate"), findMany: owners("findMany"), count: owners("count") };
    for (const operation of ["aggregate", "findMany", "count"] as const) fakePrisma.reading[operation].mockClear();
    await get(bob.token, "2026-12-03");
    const bobQueries = { aggregate: owners("aggregate"), findMany: owners("findMany"), count: owners("count") };

    expect(aliceQueries).toEqual({
      aggregate: Array(3).fill(alice.user.id),
      findMany: [alice.user.id],
      count: [alice.user.id],
    });
    expect(bobQueries).toEqual({
      aggregate: Array(3).fill(bob.user.id),
      findMany: [bob.user.id],
      count: [bob.user.id],
    });
  });

  it("ignores identity supplied in headers", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(alice, { date: "2026-12-03", value: 100 });
    seedReading(bob, { date: "2026-12-03", value: 600 });

    const res = await request(app)
      .get(`${REPORTS_PATH}?date=2026-12-03`)
      .set("Authorization", bearer(alice.token))
      .set("X-User-Id", bob.user.id);

    expectSuccess(res);
    expect(res.body.data.today).toMatchObject({ count: 1, highest: 100 });
  });

  it("requires authentication, and says nothing about the date to an anonymous caller", async () => {
    const res = await reportsFor(undefined).get(undefined, { date: "2026-02-30" });

    expect(res.status).toBe(401);
    expect(Object.values(readingCalls()).every((calls) => calls === 0)).toBe(true);
  });
});

describe("behaviour that must not change", () => {
  it("without a date the response has no date field and no readings", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    seedReading(alice, { date: "2026-12-07", value: 100 });

    const data = (await reportsFor(alice.token).get()).body.data;

    expect(Object.keys(data).sort()).toEqual(["monthToDate", "previousMonth", "timezone", "today"]);
    expect(Object.keys(data.today).sort()).toEqual(["average", "count", "from", "highest", "lowest", "to"]);
  });

  it("without a date, still asks the database for three aggregates and nothing else", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    await reportsFor(alice.token).get();

    const calls = readingCalls();
    expect(calls.aggregate).toBe(3);
    for (const [operation, count] of Object.entries(calls)) {
      if (operation !== "aggregate") expect(count, operation).toBe(0);
    }
  });
});

describe("queries, caching and failure", () => {
  it("reads only: three aggregates and one list of the day's readings", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    seedReading(alice, { date: "2026-12-03", value: 100 });
    const before = readingStore.snapshot();

    await get(alice.token, "2026-12-03");

    const calls = readingCalls();
    expect(calls.aggregate).toBe(3);
    expect(calls.findMany).toBe(1);
    for (const operation of ["create", "update", "updateMany", "delete", "deleteMany"]) {
      expect(calls[operation], operation).toBe(0);
    }
    expect(readingStore.snapshot()).toBe(before);
  });

  it("is never cached, on success or failure", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    const ok = await get(alice.token, "2026-12-03");
    const bad = await get(alice.token, "2026-12-08");

    expect(ok.status).toBe(200);
    expect(bad.status).toBe(400);
    expect(ok.headers["cache-control"]).toMatch(/no-store/);
    expect(bad.headers["cache-control"]).toMatch(/no-store/);
  });

  it("answers a generic 500 if the day's readings cannot be read: never a partial report", async () => {
    const SECRET = "connect ECONNREFUSED postgresql://sweety_admin:hunter2@db.internal:5432/sweety";
    freezeClock(NOW);
    const alice = makeActor("Alice");
    seedReading(alice, { date: "2026-12-03" });
    readingStore.failNext("findMany", new Error(SECRET));

    const res = await get(alice.token, "2026-12-03");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, message: "Internal server error." });
    expect(JSON.stringify(res.body)).not.toContain("hunter2");
  });
});
