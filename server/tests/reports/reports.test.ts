import { afterEach, describe, expect, it } from "vitest";

import { averageOf, getReports } from "../../src/modules/reports/reports.service.js";

import {
  EMPTY,
  PERIOD_KEYS,
  deleteAccount,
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
  type Actor,
  type Slot,
} from "./support.js";

afterEach(restoreClock);

// 07 Dec 2026, 15:30 in Asia/Kolkata (the default zone): the day is the same
// in UTC, so these tests exercise the periods rather than the zone.
const NOW = "2026-12-07T10:00:00Z";
const TODAY = "2026-12-07";

const SLOT_ORDER: Slot[] = ["MORNING", "AFTER_BREAKFAST", "AFTER_LUNCH", "AFTER_DINNER"];

/** Seed readings `values` across consecutive days from `start`, four a day. */
function seedValues(actor: Actor, values: number[], start: string) {
  values.forEach((value, i) => {
    const day = new Date(`${start}T00:00:00.000Z`);
    day.setUTCDate(day.getUTCDate() + Math.floor(i / 4));
    seedReading(actor, { date: day.toISOString().slice(0, 10), slot: SLOT_ORDER[i % 4]!, value });
  });
}

describe("GET /api/reports", () => {
  describe("the three periods", () => {
    /**
     * One user with data in every period and just outside each of them.
     * Expected figures are worked out by hand:
     *   today          95, 145                       -> 2 readings, avg 120
     *   month to date  95, 145, 200, 60, 180, 110    -> 6 readings, sum 790, avg 131.7
     *   previous month 100, 250, 130                 -> 3 readings, avg 160
     */
    const arrange = () => {
      const alice = makeActor("Alice");
      const rows: Array<[string, Slot, number]> = [
        [TODAY, "MORNING", 95],
        [TODAY, "AFTER_LUNCH", 145],
        ["2026-12-01", "AFTER_DINNER", 200], // first day of the month (inclusive)
        ["2026-12-03", "MORNING", 60],
        ["2026-12-03", "AFTER_LUNCH", 180],
        ["2026-12-06", "MORNING", 110],
        ["2026-11-30", "AFTER_DINNER", 130], // last day of the previous month (inclusive)
        ["2026-11-15", "MORNING", 250],
        ["2026-11-01", "MORNING", 100], // first day of the previous month (inclusive)
        // Just outside every period; each would change a figure if it leaked in.
        ["2026-10-31", "AFTER_DINNER", 599], // the day before the previous month
        ["2026-12-08", "MORNING", 41], // tomorrow
        ["2027-01-15", "MORNING", 42], // well in the future
      ];
      for (const [date, slot, value] of rows) seedReading(alice, { date, slot, value });
      return alice;
    };

    it("summarises today, month to date and the previous month", async () => {
      freezeClock(NOW);
      const alice = arrange();

      const res = await reportsFor(alice.token).get();

      expectSuccess(res);
      expect(res.body.data).toEqual({
        timezone: "Asia/Kolkata",
        today: period("2026-12-07", "2026-12-07", { highest: 145, lowest: 95, average: 120, count: 2 }),
        monthToDate: period("2026-12-01", "2026-12-07", { highest: 200, lowest: 60, average: 131.7, count: 6 }),
        previousMonth: period("2026-11-01", "2026-11-30", { highest: 250, lowest: 100, average: 160, count: 3 }),
      });
    });

    it("includes readings on the first and last day of a period, and nothing just outside", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedReading(alice, { date: "2026-10-31", value: 500 }); // before
      seedReading(alice, { date: "2026-11-01", value: 101 }); // first day in
      seedReading(alice, { date: "2026-11-30", value: 102 }); // last day in
      seedReading(alice, { date: "2026-12-01", value: 103 }); // starts month to date

      const { previousMonth, monthToDate } = (await reportsFor(alice.token).get()).body.data;

      expect(previousMonth).toMatchObject({ count: 2, lowest: 101, highest: 102 });
      expect(monthToDate).toMatchObject({ count: 1, lowest: 103, highest: 103 });
    });

    it("nests today inside month to date, which excludes the previous month", async () => {
      freezeClock(NOW);
      const alice = arrange();

      const { today, monthToDate, previousMonth } = (await reportsFor(alice.token).get()).body.data;

      expect(monthToDate.count).toBeGreaterThan(today.count);
      expect(monthToDate.highest).toBeGreaterThanOrEqual(today.highest);
      expect(monthToDate.lowest).toBeLessThanOrEqual(today.lowest);
      // 250 is the previous month's highest; it must not appear in this month.
      expect(monthToDate.highest).not.toBe(previousMonth.highest);
    });

    it("on the first of the month, today and month to date are the same single day", async () => {
      freezeClock("2026-12-01T10:00:00Z");
      const alice = makeActor("Alice");
      seedReading(alice, { date: "2026-12-01", slot: "MORNING", value: 100 });
      seedReading(alice, { date: "2026-12-01", slot: "AFTER_LUNCH", value: 140 });
      seedReading(alice, { date: "2026-11-30", value: 90 });

      const { today, monthToDate, previousMonth } = (await reportsFor(alice.token).get()).body.data;

      const expected = { highest: 140, lowest: 100, average: 120, count: 2 };
      expect(today).toEqual(period("2026-12-01", "2026-12-01", expected));
      expect(monthToDate).toEqual(period("2026-12-01", "2026-12-01", expected));
      expect(previousMonth).toMatchObject({ from: "2026-11-01", to: "2026-11-30", count: 1 });
    });
  });

  describe("empty periods", () => {
    it("a user with no readings gets null figures and a zero count in every period", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");

      const res = await reportsFor(alice.token).get();

      expectSuccess(res);
      expect(res.body.data).toEqual({
        timezone: "Asia/Kolkata",
        today: period("2026-12-07", "2026-12-07", EMPTY),
        monthToDate: period("2026-12-01", "2026-12-07", EMPTY),
        previousMonth: period("2026-11-01", "2026-11-30", EMPTY),
      });
    });

    it("null means no readings: zero is never reported in place of a missing figure", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");

      const { today } = (await reportsFor(alice.token).get()).body.data;

      expect(today.highest).toBeNull();
      expect(today.lowest).toBeNull();
      expect(today.average).toBeNull();
      expect(today.count).toBe(0);
    });

    it("each period is empty on its own", async () => {
      freezeClock(NOW);
      const onlyToday = makeActor("OnlyToday");
      const onlyEarlier = makeActor("OnlyEarlier");
      const onlyPrevious = makeActor("OnlyPrevious");
      seedReading(onlyToday, { date: TODAY, value: 100 });
      seedReading(onlyEarlier, { date: "2026-12-02", value: 100 });
      seedReading(onlyPrevious, { date: "2026-11-20", value: 100 });

      const counts = async (a: Actor) => {
        const d = (await reportsFor(a.token).get()).body.data;
        return PERIOD_KEYS.map((k) => d[k].count);
      };

      expect(await counts(onlyToday)).toEqual([1, 1, 0]);
      expect(await counts(onlyEarlier)).toEqual([0, 1, 0]);
      expect(await counts(onlyPrevious)).toEqual([0, 0, 1]);
    });

    it("readings from other months only still give empty periods", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedReading(alice, { date: "2026-10-15", value: 100 });
      seedReading(alice, { date: "2025-12-07", value: 100 }); // same day, a year ago

      const data = (await reportsFor(alice.token).get()).body.data;

      for (const key of PERIOD_KEYS) expect(data[key]).toMatchObject(EMPTY);
    });

    it("a token whose account no longer exists gets empty reports, not an error", async () => {
      freezeClock(NOW);
      const ghost = makeActor("Ghost");
      seedReading(ghost, { date: TODAY, value: 100 });
      deleteAccount(ghost);

      const res = await reportsFor(ghost.token).get();

      expectSuccess(res);
      for (const key of PERIOD_KEYS) expect(res.body.data[key]).toMatchObject(EMPTY);
    });
  });

  describe("statistics", () => {
    it("a single reading is its own highest, lowest and average", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedReading(alice, { date: TODAY, value: 137 });

      const { today } = (await reportsFor(alice.token).get()).body.data;

      expect(today).toEqual(period(TODAY, TODAY, { highest: 137, lowest: 137, average: 137, count: 1 }));
    });

    it("identical readings give identical highest and lowest", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedValues(alice, [110, 110, 110], TODAY);

      const { today } = (await reportsFor(alice.token).get()).body.data;

      expect(today).toMatchObject({ highest: 110, lowest: 110, average: 110, count: 3 });
    });

    it("reports the accepted extremes (40 and 600) exactly", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedReading(alice, { date: TODAY, slot: "MORNING", value: 40 });
      seedReading(alice, { date: TODAY, slot: "AFTER_DINNER", value: 600 });

      const { today } = (await reportsFor(alice.token).get()).body.data;

      expect(today).toMatchObject({ highest: 600, lowest: 40, average: 320, count: 2 });
    });

    it("finds the extremes whichever order the readings were saved in", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedReading(alice, { date: TODAY, slot: "AFTER_DINNER", value: 300 });
      seedReading(alice, { date: "2026-12-02", slot: "MORNING", value: 55 });
      seedReading(alice, { date: "2026-12-05", slot: "AFTER_LUNCH", value: 410 });
      seedReading(alice, { date: "2026-12-04", slot: "MORNING", value: 120 });

      const { monthToDate } = (await reportsFor(alice.token).get()).body.data;

      expect(monthToDate).toMatchObject({ highest: 410, lowest: 55, count: 4 });
    });

    // average = mean of the period, to one decimal place, halves rounding up.
    it.each([
      ["a whole-number mean has no decimal part", [95, 145], 120],
      ["an exact tenth", [100, 101], 100.5],
      ["a repeating third rounds down", [100, 100, 101], 100.3],
      ["a repeating two-thirds rounds up", [100, 101, 101], 100.7],
      ["an exact quarter rounds half up", [120, 120, 120, 121], 120.3],
      ["an exact half at the second decimal rounds up", [...Array(9).fill(100), ...Array(11).fill(101)], 100.6],
      ["just below a half at the second decimal rounds down", [...Array(24).fill(100), 101], 100],
      ["the extremes together", [40, 600], 320],
      ["six readings", [110, 95, 200, 60, 180, 145], 131.7],
    ])("average: %s", async (_label, values, expected) => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedValues(alice, values, "2026-12-01");

      const { monthToDate } = (await reportsFor(alice.token).get()).body.data;

      expect(monthToDate.count).toBe(values.length);
      expect(monthToDate.average).toBe(expected);
    });

    it("rounds an exact half up even where floating point would round it down", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      // 19 x 100 + 101 = 2001 over 20 readings is exactly 100.05. A double
      // stores that as 100.04999..., so a float average would report 100.0.
      seedValues(alice, [...Array(19).fill(100), 101], "2026-12-01");

      const { monthToDate } = (await reportsFor(alice.token).get()).body.data;

      expect(monthToDate.count).toBe(20);
      expect(monthToDate.average).toBe(100.1);
    });

    it("reports average as a JSON number with at most one decimal", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedValues(alice, [100, 100, 101], "2026-12-01");

      const res = await reportsFor(alice.token).get();

      expect(typeof res.body.data.monthToDate.average).toBe("number");
      expect(res.text).toMatch(/"average":100\.3[,}]/);
    });

    it("keeps highest, lowest and count as whole numbers", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedValues(alice, [100, 101, 130], TODAY);

      const { today } = (await reportsFor(alice.token).get()).body.data;

      for (const field of ["highest", "lowest", "count"]) expect(Number.isInteger(today[field])).toBe(true);
    });
  });

  describe("user isolation", () => {
    it("never mixes another user's readings into any figure", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");
      for (const [date, slot, value] of [
        [TODAY, "MORNING", 100],
        ["2026-12-02", "MORNING", 120],
        ["2026-11-10", "MORNING", 110],
      ] as const) {
        seedReading(alice, { date, slot, value });
      }
      // Bob has the extremes in every period, which would move every figure.
      for (const [date, slot, value] of [
        [TODAY, "MORNING", 600],
        [TODAY, "AFTER_DINNER", 40],
        ["2026-12-02", "AFTER_LUNCH", 599],
        ["2026-11-10", "AFTER_LUNCH", 41],
      ] as const) {
        seedReading(bob, { date, slot, value });
      }

      const mine = (await reportsFor(alice.token).get()).body.data;
      const theirs = (await reportsFor(bob.token).get()).body.data;

      expect(mine.today).toMatchObject({ highest: 100, lowest: 100, average: 100, count: 1 });
      expect(mine.monthToDate).toMatchObject({ highest: 120, lowest: 100, average: 110, count: 2 });
      expect(mine.previousMonth).toMatchObject({ highest: 110, lowest: 110, average: 110, count: 1 });
      expect(theirs.today).toMatchObject({ highest: 600, lowest: 40, average: 320, count: 2 });
      expect(theirs.monthToDate.count).toBe(3);
      expect(theirs.previousMonth).toMatchObject({ highest: 41, lowest: 41, count: 1 });
    });

    it("gives a user with no readings empty reports while others have plenty", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");
      seedValues(bob, Array(12).fill(150), "2026-12-01");
      seedReading(bob, { date: "2026-11-05", value: 150 });

      const data = (await reportsFor(alice.token).get()).body.data;

      for (const key of PERIOD_KEYS) expect(data[key]).toMatchObject(EMPTY);
    });

    it("scopes every database query to the authenticated user", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");
      seedReading(alice, { date: TODAY });
      seedReading(bob, { date: TODAY });

      await reportsFor(alice.token).get();
      const aliceQueries = (fakePrisma.reading.aggregate.mock.calls as Array<[{ where: { userId?: string } }]>).map(
        ([args]) => args.where.userId,
      );
      fakePrisma.reading.aggregate.mockClear();
      await reportsFor(bob.token).get();
      const bobQueries = (fakePrisma.reading.aggregate.mock.calls as Array<[{ where: { userId?: string } }]>).map(
        ([args]) => args.where.userId,
      );

      expect(aliceQueries).toEqual([alice.user.id, alice.user.id, alice.user.id]);
      expect(bobQueries).toEqual([bob.user.id, bob.user.id, bob.user.id]);
    });
  });

  describe("response shape", () => {
    it("has exactly the documented fields and no owner or credential data", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedReading(alice, { date: TODAY });

      const res = await reportsFor(alice.token).get();

      expectSuccess(res);
      expect(res.body.message).toBe("Reports retrieved successfully.");
      expect(Object.keys(res.body).sort()).toEqual(["data", "message", "success"]);
      expect(Object.keys(res.body.data).sort()).toEqual(["monthToDate", "previousMonth", "timezone", "today"]);
      for (const key of PERIOD_KEYS) {
        expect(Object.keys(res.body.data[key]).sort()).toEqual(["average", "count", "from", "highest", "lowest", "to"]);
      }
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(alice.user.id);
      expect(text).not.toContain(alice.user.email);
      expectNoInternals(res.body);
    });
  });

  describe("efficiency", () => {
    it("asks the database for three aggregates and fetches no reading rows", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedValues(alice, Array(40).fill(120), "2026-11-01");

      const res = await reportsFor(alice.token).get();

      expectSuccess(res);
      const calls = readingCalls();
      expect(calls.aggregate).toBe(3);
      for (const [operation, count] of Object.entries(calls)) {
        if (operation !== "aggregate") expect(count, operation).toBe(0);
      }
    });

    it("leaves the readings untouched", async () => {
      freezeClock(NOW);
      const alice = makeActor("Alice");
      seedValues(alice, [100, 110, 120], TODAY);
      const before = readingStore.snapshot();

      await reportsFor(alice.token).get();

      expect(readingStore.snapshot()).toBe(before);
    });
  });

  describe("database failures", () => {
    const SECRET = "connect ECONNREFUSED postgresql://sweety_admin:hunter2@db.internal:5432/sweety";

    it("answers a generic 500 that reveals nothing", async () => {
      const alice = makeActor("Alice");
      readingStore.failReads(new Error(SECRET));

      const res = await reportsFor(alice.token).get();

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ success: false, message: "Internal server error." });
      expect(JSON.stringify(res.body)).not.toContain("hunter2");
    });

    it("fails the whole request if any one of the three queries fails: never a partial report", async () => {
      const alice = makeActor("Alice");
      seedReading(alice, { date: "2026-12-07" });
      readingStore.failNext("aggregate", new Error(SECRET));

      const res = await reportsFor(alice.token).get();

      expect(res.status).toBe(500);
      expect(res.body.data).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain("hunter2");
    });
  });
});

describe("averageOf", () => {
  // Rounds the mean to one decimal place, halves up. Several of these inputs
  // are ones where `Number((sum / count).toFixed(1))` gets the answer wrong.
  it.each([
    [240, 2, 120],
    [201, 2, 100.5],
    [301, 3, 100.3],
    [302, 3, 100.7],
    [481, 4, 120.3], // 120.25: an exact half rounds up
    [2001, 20, 100.1], // 100.05: toFixed(1) gives "100.0"
    [801, 20, 40.1], // 40.05: toFixed(1) gives "40.0"
    [803, 20, 40.2], // 40.15
    [811, 20, 40.6], // 40.55
    [2501, 25, 100], // 100.04: just below a half rounds down
    [40, 1, 40],
    [600, 1, 600],
  ])("%i over %i readings is %f", (sum, count, expected) => {
    expect(averageOf(sum, count)).toBe(expected);
  });
});

describe("getReports (service)", () => {
  it("uses the instant it is given, not the current time", async () => {
    // No frozen clock: the real date is irrelevant to this instant.
    const alice = makeActor("Alice");
    seedReading(alice, { date: "2026-03-31", value: 111 });
    seedReading(alice, { date: "2026-04-01", value: 222 });
    const instant = new Date("2026-03-31T20:00:00Z");

    const inUtc = await getReports(alice.user.id, "UTC", instant);
    const inKolkata = await getReports(alice.user.id, "Asia/Kolkata", instant);

    expect(inUtc.today).toMatchObject({ from: "2026-03-31", highest: 111, count: 1 });
    expect(inKolkata.today).toMatchObject({ from: "2026-04-01", highest: 222, count: 1 });
    expect(inKolkata.previousMonth).toMatchObject({ from: "2026-03-01", to: "2026-03-31", highest: 111 });
  });
});
