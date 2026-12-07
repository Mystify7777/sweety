/**
 * Calendar arithmetic for the report periods.
 *
 * Everything here works on `YYYY-MM-DD` strings and plain integers. No `Date`
 * local-time getter is used, so the server's own time zone can never shift a
 * boundary: "today" is decided once, in the client's zone (see
 * `todayInTimeZone`), and every period is derived from that one string.
 */

export interface DateRange {
  /** First day of the period, inclusive (`YYYY-MM-DD`). */
  from: string;
  /** Last day of the period, inclusive (`YYYY-MM-DD`). */
  to: string;
}

export interface ReportPeriods {
  today: DateRange;
  monthToDate: DateRange;
  previousMonth: DateRange;
}

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (value: number, width: number) => String(value).padStart(width, "0");

const day = (year: number, month: number, dayOfMonth: number) =>
  `${pad(year, 4)}-${pad(month, 2)}-${pad(dayOfMonth, 2)}`;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;

  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * The three reporting periods for a given "today":
 *  - today:          that single day
 *  - month to date:  the 1st of its month through that day
 *  - previous month: the whole of the calendar month before it
 *                    (December of the previous year when today is in January)
 */
export function computeReportPeriods(today: string): ReportPeriods {
  const match = CALENDAR_DAY.exec(today);

  if (!match) throw new RangeError(`Expected a YYYY-MM-DD date, got "${today}".`);

  const year = Number(match[1]);
  const month = Number(match[2]);
  const previousYear = month === 1 ? year - 1 : year;
  const previousMonth = month === 1 ? 12 : month - 1;

  return {
    today: { from: today, to: today },
    monthToDate: { from: day(year, month, 1), to: today },
    previousMonth: {
      from: day(previousYear, previousMonth, 1),
      to: day(previousYear, previousMonth, daysInMonth(previousYear, previousMonth)),
    },
  };
}
