import { prisma } from "../../lib/prisma.js";
import { todayInTimeZone } from "../readings/readings.timezone.js";
import { computeReportPeriods } from "./reports.periods.js";
import type { DateRange } from "./reports.periods.js";

export interface ReportSummary extends DateRange {
  highest: number | null;
  lowest: number | null;
  /** Mean value rounded to one decimal place (half up). */
  average: number | null;
  count: number;
}

export interface Reports {
  timezone: string;
  today: ReportSummary;
  monthToDate: ReportSummary;
  previousMonth: ReportSummary;
}

// Readings store a calendar date as UTC midnight (`@db.Date`), so a range is
// compared against UTC midnight too; no local-time conversion is involved.
const utcMidnight = (isoDay: string) => new Date(`${isoDay}T00:00:00.000Z`);

/**
 * Mean of `count` whole-number values, rounded half up to one decimal.
 *
 * Computed from the integer sum, so an exact half (2001 / 20 = 100.05) is
 * decided by integer arithmetic rather than by how a double happens to store
 * it. This matters for `toFixed(1)`, which turns 100.05 into "100.0".
 */
export function averageOf(sum: number, count: number): number {
  return Math.round((sum * 10) / count) / 10;
}

// One aggregate query per period. The database computes count, sum, min and
// max, so no reading rows are fetched. `userId` is part of every `where`,
// taken from the verified token by the caller, never from the request.
async function summarize(userId: string, range: DateRange): Promise<ReportSummary> {
  const stats = await prisma.reading.aggregate({
    where: {
      userId,
      date: { gte: utcMidnight(range.from), lte: utcMidnight(range.to) },
    },
    _count: { _all: true },
    _sum: { value: true },
    _min: { value: true },
    _max: { value: true },
  });

  const count = stats._count._all;
  const sum = stats._sum.value;

  return {
    from: range.from,
    to: range.to,
    highest: stats._max.value,
    lowest: stats._min.value,
    average: count > 0 && sum !== null ? averageOf(sum, count) : null,
    count,
  };
}

export async function getReports(
  userId: string,
  timeZone: string,
  now: Date = new Date(),
): Promise<Reports> {
  // "Today" is read once, so all three periods agree even if midnight passes
  // while the queries run.
  const periods = computeReportPeriods(todayInTimeZone(timeZone, now));

  const [today, monthToDate, previousMonth] = await Promise.all([
    summarize(userId, periods.today),
    summarize(userId, periods.monthToDate),
    summarize(userId, periods.previousMonth),
  ]);

  return { timezone: timeZone, today, monthToDate, previousMonth };
}
