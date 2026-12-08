import type { ReportSummary } from '../api/types.ts'
import { formatDisplayDate, isValidCalendarDate, MIN_DATE } from './dates.ts'

export type PeriodKey = 'today' | 'monthToDate' | 'previousMonth'

/** The report periods, in the order of the period tabs. */
export const PERIODS: { key: PeriodKey; label: string; emptyTitle: string }[] = [
  { key: 'today', label: 'Day', emptyTitle: 'No readings on this day' },
  { key: 'monthToDate', label: 'Month to date', emptyTitle: 'No readings in month to date' },
  { key: 'previousMonth', label: 'Previous month', emptyTitle: 'No readings in previous month' },
]

/**
 * Why a typed report date cannot be used, or null if it can. `today` is the
 * calendar date in the user's zone; dates compare as `YYYY-MM-DD` strings, so
 * no time zone can shift them. The wording matches the reading form.
 */
export function reportDateProblem(value: string, today: string): string | null {
  if (!value) return 'Choose a date.'
  if (!isValidCalendarDate(value)) return `Enter a valid date on or after ${MIN_DATE}.`
  if (value > today) return 'The date cannot be in the future.'
  return null
}

/** "Dec 3, 2026" for a single day, "Dec 1, 2026 – Dec 3, 2026" for a range. */
export function formatPeriodRange(from: string, to: string): string {
  return from === to ? formatDisplayDate(from) : `${formatDisplayDate(from)} – ${formatDisplayDate(to)}`
}

export interface StatCard {
  key: 'highest' | 'lowest' | 'average' | 'count'
  label: string
  value: string
  /** Empty when the figure has no unit or there is no figure. */
  unit: string
}

const MISSING = '—'

/**
 * The four figures every report period exposes. An empty period has no
 * highest, lowest or average (the server sends null, never 0), which shows as
 * a dash. The average is already rounded to one decimal; it is shown with one
 * decimal so a column of averages lines up.
 */
export function summaryStats(summary: ReportSummary): StatCard[] {
  const figure = (value: number | null, format: (n: number) => string) =>
    value === null ? { value: MISSING, unit: '' } : { value: format(value), unit: 'mg/dL' }

  return [
    { key: 'highest', label: 'Highest', ...figure(summary.highest, String) },
    { key: 'lowest', label: 'Lowest', ...figure(summary.lowest, String) },
    { key: 'average', label: 'Average', ...figure(summary.average, (n) => n.toFixed(1)) },
    { key: 'count', label: summary.count === 1 ? 'Reading' : 'Readings', value: String(summary.count), unit: '' },
  ]
}
