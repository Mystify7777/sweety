import { ReadingSlot } from "../../generated/prisma/enums.js";
import { prisma } from "../../lib/prisma.js";
import { MAX_LIST_LIMIT } from "../readings/readings.schemas.js";
import { listReadings } from "../readings/readings.service.js";
import type { PublicReading } from "../readings/readings.service.js";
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

/** The daily report for a selected date also carries that day's readings. */
export interface DailyReportSummary extends ReportSummary {
  /** The day's readings in time-of-day order (morning first). */
  readings: PublicReading[];
}

/**
 * The report for a selected date. The period keys are the same as `Reports`,
 * anchored on `date` instead of on today: `today` is the selected day,
 * `monthToDate` runs from the 1st of its month through it, and `previousMonth`
 * is the whole calendar month before its month.
 */
export interface SelectedDateReports extends Omit<Reports, "today"> {
  date: string;
  today: DailyReportSummary;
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

// Slots in the order the day runs, which is the enum's declaration order.
const SLOT_ORDER: string[] = Object.values(ReadingSlot);

/**
 * The report as of a selected calendar day (`YYYY-MM-DD`, already validated
 * and known not to be in the future by the caller).
 *
 * The three periods come from the same `computeReportPeriods` as the default
 * report, just anchored on `date`, so a boundary can never disagree between
 * the two. The day's readings are read through the readings list, which is
 * already scoped to `userId` and returns readings in their public shape.
 */
export async function getReportsForDate(
  userId: string,
  timeZone: string,
  date: string,
): Promise<SelectedDateReports> {
  const periods = computeReportPeriods(date);
  const day = utcMidnight(date);

  const [today, monthToDate, previousMonth, daily] = await Promise.all([
    summarize(userId, periods.today),
    summarize(userId, periods.monthToDate),
    summarize(userId, periods.previousMonth),
    // At most one reading per slot per day, so a single page is always enough.
    listReadings(userId, { from: day, to: day, limit: MAX_LIST_LIMIT, offset: 0 }),
  ]);

  const readings = [...daily.readings].sort(
    (a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot),
  );

  return { timezone: timeZone, date, today: { ...today, readings }, monthToDate, previousMonth };
}
