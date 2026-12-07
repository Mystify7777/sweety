import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import app from "../../src/app.js";
import { bearer } from "../helpers/auth.js";
import {
  TIME_ZONE,
  addDays,
  expectBadRequest,
  expectSuccess,
  freezeClock,
  makeActor,
  period,
  readingCalls,
  readingsApiFor,
  reportsFor,
  restoreClock,
  seedReading,
  validReading,
  type Slot,
} from "./support.js";

afterEach(() => {
  restoreClock();
  vi.unstubAllEnvs();
});

const SLOTS: Slot[] = ["MORNING", "AFTER_BREAKFAST", "AFTER_LUNCH", "AFTER_DINNER"];

interface Case {
  label: string;
  at: string; // the instant "now" is frozen at
  zone: string | undefined; // X-Timezone header (undefined = not sent)
  timezone: string; // what the response must report
  today: string;
  mtdFrom: string;
  prevFrom: string;
  prevTo: string;
}

/**
 * Expected dates are worked out by hand from each zone's UTC offset at the
 * frozen instant, and deliberately not derived with the code under test.
 *
 *  2026-03-31T20:00Z  UTC 31 Mar 20:00 | Kolkata 1 Apr 01:30 | Kiritimati 1 Apr 10:00
 *                     Los Angeles 31 Mar 13:00 (PDT) | Pago Pago 31 Mar 09:00
 *  2026-12-31T19:00Z  UTC 31 Dec 19:00 | Kolkata 1 Jan 00:30 | Auckland 1 Jan 08:00
 *                     Los Angeles 31 Dec 11:00
 *  2026-03-01T03:00Z  UTC 1 Mar 03:00 | Kolkata 1 Mar 08:30 | Los Angeles 28 Feb 19:00
 *                     Pago Pago 28 Feb 16:00
 */
const MONTH_END = "2026-03-31T20:00:00Z";
const YEAR_END = "2026-12-31T19:00:00Z";
const MONTH_START = "2026-03-01T03:00:00Z";

const cases: Case[] = [
  // The same instant is a different month in different zones.
  { label: "default zone is already April", at: MONTH_END, zone: undefined, timezone: "Asia/Kolkata", today: "2026-04-01", mtdFrom: "2026-04-01", prevFrom: "2026-03-01", prevTo: "2026-03-31" },
  { label: "UTC is still March", at: MONTH_END, zone: "UTC", timezone: "UTC", today: "2026-03-31", mtdFrom: "2026-03-01", prevFrom: "2026-02-01", prevTo: "2026-02-28" },
  { label: "Kiritimati (UTC+14) is already April", at: MONTH_END, zone: "Pacific/Kiritimati", timezone: "Pacific/Kiritimati", today: "2026-04-01", mtdFrom: "2026-04-01", prevFrom: "2026-03-01", prevTo: "2026-03-31" },
  { label: "Los Angeles is still March", at: MONTH_END, zone: "America/Los_Angeles", timezone: "America/Los_Angeles", today: "2026-03-31", mtdFrom: "2026-03-01", prevFrom: "2026-02-01", prevTo: "2026-02-28" },
  { label: "Pago Pago (UTC-11) is still March", at: MONTH_END, zone: "Pacific/Pago_Pago", timezone: "Pacific/Pago_Pago", today: "2026-03-31", mtdFrom: "2026-03-01", prevFrom: "2026-02-01", prevTo: "2026-02-28" },
  // Year boundary: the previous month of January is December of the year before.
  { label: "default zone has entered the new year", at: YEAR_END, zone: undefined, timezone: "Asia/Kolkata", today: "2027-01-01", mtdFrom: "2027-01-01", prevFrom: "2026-12-01", prevTo: "2026-12-31" },
  { label: "UTC is still on the last day of the year", at: YEAR_END, zone: "UTC", timezone: "UTC", today: "2026-12-31", mtdFrom: "2026-12-01", prevFrom: "2026-11-01", prevTo: "2026-11-30" },
  { label: "Auckland has entered the new year", at: YEAR_END, zone: "Pacific/Auckland", timezone: "Pacific/Auckland", today: "2027-01-01", mtdFrom: "2027-01-01", prevFrom: "2026-12-01", prevTo: "2026-12-31" },
  { label: "Los Angeles is still in the old year", at: YEAR_END, zone: "America/Los_Angeles", timezone: "America/Los_Angeles", today: "2026-12-31", mtdFrom: "2026-12-01", prevFrom: "2026-11-01", prevTo: "2026-11-30" },
  // Mid-January and leap-year February.
  { label: "mid January", at: "2027-01-15T12:00:00Z", zone: undefined, timezone: "Asia/Kolkata", today: "2027-01-15", mtdFrom: "2027-01-01", prevFrom: "2026-12-01", prevTo: "2026-12-31" },
  { label: "March after a leap February", at: "2028-03-10T12:00:00Z", zone: undefined, timezone: "Asia/Kolkata", today: "2028-03-10", mtdFrom: "2028-03-01", prevFrom: "2028-02-01", prevTo: "2028-02-29" },
  { label: "March after a non-leap February", at: "2027-03-10T12:00:00Z", zone: undefined, timezone: "Asia/Kolkata", today: "2027-03-10", mtdFrom: "2027-03-01", prevFrom: "2027-02-01", prevTo: "2027-02-28" },
  // Behind UTC: the zone is still on the previous day.
  { label: "Los Angeles is a day behind UTC", at: MONTH_START, zone: "America/Los_Angeles", timezone: "America/Los_Angeles", today: "2026-02-28", mtdFrom: "2026-02-01", prevFrom: "2026-01-01", prevTo: "2026-01-31" },
  { label: "Pago Pago is a day behind UTC", at: MONTH_START, zone: "Pacific/Pago_Pago", timezone: "Pacific/Pago_Pago", today: "2026-02-28", mtdFrom: "2026-02-01", prevFrom: "2026-01-01", prevTo: "2026-01-31" },
  { label: "default zone and UTC agree", at: MONTH_START, zone: undefined, timezone: "Asia/Kolkata", today: "2026-03-01", mtdFrom: "2026-03-01", prevFrom: "2026-02-01", prevTo: "2026-02-28" },
];

describe("periods follow the client's calendar", () => {
  it.each(cases)("$label", async (c) => {
    freezeClock(c.at);
    const alice = makeActor("Alice");

    // Readings on and just outside every boundary, each with a distinctive value.
    const rows: Array<{ date: string; slot: Slot; value: number }> = [
      { date: addDays(c.prevFrom, -1), slot: "MORNING", value: 500 }, // the day before the previous month
      { date: c.prevFrom, slot: "MORNING", value: 101 },
      { date: c.prevTo, slot: "AFTER_DINNER", value: 102 },
      { date: c.mtdFrom, slot: "MORNING", value: 103 },
      { date: c.today, slot: "AFTER_LUNCH", value: 104 },
      { date: addDays(c.today, 1), slot: "MORNING", value: 501 }, // tomorrow, in the client's zone
    ];
    rows.forEach((r) => seedReading(alice, r));

    const res = await reportsFor(alice.token).get(c.zone);

    expectSuccess(res);
    const { data } = res.body;
    expect(data.timezone).toBe(c.timezone);
    expect(data.today).toMatchObject({ from: c.today, to: c.today });
    expect(data.monthToDate).toMatchObject({ from: c.mtdFrom, to: c.today });
    expect(data.previousMonth).toMatchObject({ from: c.prevFrom, to: c.prevTo });

    // Membership is decided by plain string comparison of the hand-written ranges.
    const within = (from: string, to: string) => rows.filter((r) => r.date >= from && r.date <= to).map((r) => r.value);
    for (const [key, from, to] of [
      ["today", c.today, c.today],
      ["monthToDate", c.mtdFrom, c.today],
      ["previousMonth", c.prevFrom, c.prevTo],
    ] as const) {
      const values = within(from, to);
      expect(data[key], key).toMatchObject({
        count: values.length,
        highest: values.length ? Math.max(...values) : null,
        lowest: values.length ? Math.min(...values) : null,
      });
    }
    // Neither boundary decoy (500, 501) may appear in any figure.
    expect(JSON.stringify(data)).not.toMatch(/\b50[01]\b/);
  });
});

describe("midnight in the client's zone", () => {
  // Midnight in Kolkata (UTC+5:30) is 18:30 UTC the evening before.
  it("starts a new day exactly at local midnight, not at UTC midnight", async () => {
    freezeClock("2026-03-01T18:29:59Z");
    const alice = makeActor("Alice");
    seedReading(alice, { date: "2026-03-01", value: 111 });
    seedReading(alice, { date: "2026-03-02", value: 222 });

    const before = (await reportsFor(alice.token).get()).body.data;
    vi.setSystemTime(new Date("2026-03-01T18:30:00Z"));
    const after = (await reportsFor(alice.token).get()).body.data;

    expect(before.today).toMatchObject({ from: "2026-03-01", highest: 111, count: 1 });
    expect(after.today).toMatchObject({ from: "2026-03-02", highest: 222, count: 1 });
  });

  it("starts a new month exactly at local midnight on the 1st", async () => {
    freezeClock("2026-03-31T18:29:59Z");
    const alice = makeActor("Alice");
    seedReading(alice, { date: "2026-03-31", value: 150 });

    const before = (await reportsFor(alice.token).get()).body.data;
    vi.setSystemTime(new Date("2026-03-31T18:30:00Z"));
    const after = (await reportsFor(alice.token).get()).body.data;

    expect(before.monthToDate).toMatchObject({ from: "2026-03-01", to: "2026-03-31", count: 1 });
    expect(before.previousMonth).toMatchObject({ from: "2026-02-01", count: 0 });
    // After midnight the reading from 31 March belongs to the previous month.
    expect(after.monthToDate).toMatchObject({ from: "2026-04-01", to: "2026-04-01", count: 0 });
    expect(after.previousMonth).toMatchObject({ from: "2026-03-01", to: "2026-03-31", count: 1, highest: 150 });
  });
});

describe("the server's own time zone makes no difference", () => {
  const SERVER_ZONES = ["UTC", "Asia/Kolkata", "Pacific/Kiritimati", "Pacific/Pago_Pago", "America/Los_Angeles"];

  it("gives identical reports whatever zone the server process runs in", async () => {
    const reports: unknown[] = [];

    for (const serverZone of SERVER_ZONES) {
      vi.stubEnv("TZ", serverZone);
      freezeClock(MONTH_END); // 1 April in the default client zone
      const alice = makeActor("Alice");
      // Readings stored on every boundary day: a Date built in the server's
      // local time would land a day away from them in most of these zones.
      for (const [date, slot, value] of [
        ["2026-02-28", "MORNING", 90], // before the previous month
        ["2026-03-01", "MORNING", 101], // first day of the previous month
        ["2026-03-31", "AFTER_DINNER", 102], // last day of the previous month
        ["2026-04-01", "MORNING", 103], // today and the first day of the month
        ["2026-04-02", "MORNING", 400], // tomorrow
      ] as const) {
        seedReading(alice, { date, slot, value });
      }

      reports.push((await reportsFor(alice.token).get()).body.data);
      restoreClock();
    }

    expect(reports[0]).toEqual({
      timezone: "Asia/Kolkata",
      today: period("2026-04-01", "2026-04-01", { highest: 103, lowest: 103, average: 103, count: 1 }),
      monthToDate: period("2026-04-01", "2026-04-01", { highest: 103, lowest: 103, average: 103, count: 1 }),
      previousMonth: period("2026-03-01", "2026-03-31", { highest: 102, lowest: 101, average: 101.5, count: 2 }),
    });
    for (const [i, report] of reports.entries()) expect(report, SERVER_ZONES[i]).toEqual(reports[0]);
  });
});

describe("X-Timezone", () => {
  it("defaults to Asia/Kolkata when the header is absent, and says so", async () => {
    freezeClock(MONTH_END);
    const alice = makeActor("Alice");

    const res = await reportsFor(alice.token).get();

    expect(res.body.data.timezone).toBe(TIME_ZONE.default);
    // Not the UTC date: at this instant India is already a day ahead.
    expect(res.body.data.today.from).toBe("2026-04-01");
  });

  it.each(["Asia/Kolkata", "UTC", "America/New_York", "Europe/London", "Pacific/Kiritimati", "America/Argentina/Buenos_Aires", "Etc/GMT+5"])(
    "accepts the valid IANA zone %s and reports it back",
    async (zone) => {
      freezeClock(MONTH_END);
      const alice = makeActor("Alice");

      const res = await reportsFor(alice.token).get(zone);

      expectSuccess(res);
      expect(res.body.data.timezone).toBe(zone);
    },
  );

  const invalid: Array<[string, string]> = [
    ["a misspelled zone", "Asia/Kolkatta"],
    ["a made-up region", "Mars/Phobos"],
    ["a made-up name", "Not_A_Zone"],
    ["a numeric offset", "+05:30"],
    ["a negative numeric offset", "-08:00"],
    ["a UTC-plus offset", "UTC+5"],
    ["a GMT offset", "GMT+5:30"],
    ["a name with a space", "Asia Kolkata"],
    ["too many path segments", "a/b/c/d"],
    ["two zones in one header", "UTC, Asia/Kolkata"],
    ["a path traversal string", "../../etc/passwd"],
    ["an injection attempt", "Asia/Kolkata;DROP TABLE x"],
    ["an empty value", ""],
    ["a very long value", "A".repeat(200)],
  ];

  it.each(invalid)("rejects %s with a 400 and queries nothing", async (_label, zone) => {
    const alice = makeActor("Alice");

    const res = await reportsFor(alice.token).get(zone);

    expectBadRequest(res);
    expect(res.body.message).toContain(TIME_ZONE.invalidMessagePart);
    expect(readingCalls().aggregate).toBe(0);
  });

  it("rejects an invalid zone with exactly the same status and message as the readings API", async () => {
    const alice = makeActor("Alice");

    for (const [label, zone] of invalid) {
      const report = await reportsFor(alice.token).get(zone);
      const reading = await readingsApiFor(alice.token).create(validReading(), zone);

      expect(report.status, label).toBe(reading.status);
      expect(report.body, label).toEqual(reading.body);
    }
  });

  it("is allowed through CORS, so a browser can send it", async () => {
    const res = await request(app)
      .options("/api/reports")
      .set("Origin", "http://localhost:5173")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "authorization,x-timezone");

    expect(res.status).toBeLessThan(300);
    expect(res.headers["access-control-allow-headers"]?.toLowerCase()).toContain("x-timezone");
    expect(res.headers["access-control-allow-headers"]?.toLowerCase()).toContain("authorization");
    expect(res.headers["access-control-allow-methods"]).toContain("GET");
  });

  it("is checked even when the user has no readings", async () => {
    const alice = makeActor("Alice");

    expectBadRequest(await reportsFor(alice.token).get("Mars/Phobos"));
  });

  it("sends the header on the wire in the documented spelling", async () => {
    freezeClock(MONTH_END);
    const alice = makeActor("Alice");

    const res = await request(app).get("/api/reports").set("Authorization", bearer(alice.token)).set("x-timezone", "UTC");

    expect(res.body.data.timezone).toBe("UTC"); // header names are case-insensitive
  });
});
