import { describe, expect, it } from "vitest";

import { computeReportPeriods } from "../../src/modules/reports/reports.periods.js";

/**
 * The pure calendar arithmetic behind the report periods. Expected values are
 * written out by hand, never derived with the code under test.
 */
describe("computeReportPeriods", () => {
  const cases: Array<[string, string, string, string, string]> = [
    // today,        mtd from,     prev from,    prev to,      note
    ["2026-12-07", "2026-12-01", "2026-11-01", "2026-11-30", "an ordinary mid-month day"],
    ["2026-12-01", "2026-12-01", "2026-11-01", "2026-11-30", "the first of the month"],
    ["2026-12-31", "2026-12-01", "2026-11-01", "2026-11-30", "the last day of the year"],
    ["2026-01-01", "2026-01-01", "2025-12-01", "2025-12-31", "New Year's Day: previous month is last December"],
    ["2026-01-31", "2026-01-01", "2025-12-01", "2025-12-31", "end of January"],
    ["2027-01-15", "2027-01-01", "2026-12-01", "2026-12-31", "mid January"],
    ["2026-03-10", "2026-03-01", "2026-02-01", "2026-02-28", "March after a non-leap February"],
    ["2028-03-10", "2028-03-01", "2028-02-01", "2028-02-29", "March after a leap February"],
    ["2100-03-10", "2100-03-01", "2100-02-01", "2100-02-28", "2100 is not a leap year (divisible by 100)"],
    ["2000-03-10", "2000-03-01", "2000-02-01", "2000-02-29", "2000 is a leap year (divisible by 400)"],
    ["2026-05-20", "2026-05-01", "2026-04-01", "2026-04-30", "after a 30-day month"],
    ["2026-08-05", "2026-08-01", "2026-07-01", "2026-07-31", "after a 31-day month"],
    ["2026-07-05", "2026-07-01", "2026-06-01", "2026-06-30", "July follows 30-day June"],
    ["2026-10-31", "2026-10-01", "2026-09-01", "2026-09-30", "last day of a 31-day month"],
    ["2026-02-28", "2026-02-01", "2026-01-01", "2026-01-31", "February follows January"],
    ["2028-02-29", "2028-02-01", "2028-01-01", "2028-01-31", "a leap day itself"],
  ];

  it.each(cases)("%s (%s)", (today, mtdFrom, prevFrom, prevTo) => {
    expect(computeReportPeriods(today)).toEqual({
      today: { from: today, to: today },
      monthToDate: { from: mtdFrom, to: today },
      previousMonth: { from: prevFrom, to: prevTo },
    });
  });

  it("returns a single-day month to date on the 1st", () => {
    const { monthToDate } = computeReportPeriods("2026-06-01");
    expect(monthToDate).toEqual({ from: "2026-06-01", to: "2026-06-01" });
  });

  it.each(["2026-1-5", "2026-13-01x", "", "tomorrow", "2026-03-10T00:00:00Z", " 2026-03-10"])(
    "refuses %j, which is not a plain YYYY-MM-DD day",
    (bad) => {
      expect(() => computeReportPeriods(bad)).toThrow(RangeError);
    },
  );

  it("does not depend on the process time zone", () => {
    const original = process.env.TZ;
    try {
      for (const zone of ["UTC", "Asia/Kolkata", "Pacific/Kiritimati", "America/Los_Angeles", "Pacific/Pago_Pago"]) {
        process.env.TZ = zone;
        expect(computeReportPeriods("2027-01-01").previousMonth, zone).toEqual({
          from: "2026-12-01",
          to: "2026-12-31",
        });
        expect(computeReportPeriods("2028-03-01").previousMonth, zone).toEqual({
          from: "2028-02-01",
          to: "2028-02-29",
        });
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});
