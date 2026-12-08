import { describe, expect, it } from 'vitest'
import type { ReportSummary } from '../api/types.ts'
import { PERIODS, formatPeriodRange, reportDateProblem, summaryStats } from './reports.ts'

const summary = (over: Partial<ReportSummary> = {}): ReportSummary => ({
  from: '2026-12-01',
  to: '2026-12-03',
  highest: 180,
  lowest: 60,
  average: 120,
  count: 3,
  ...over,
})

describe('reportDateProblem', () => {
  const TODAY = '2026-12-07'

  it('accepts today, earlier days, and the earliest allowed day', () => {
    expect(reportDateProblem('2026-12-07', TODAY)).toBeNull()
    expect(reportDateProblem('2026-12-06', TODAY)).toBeNull()
    expect(reportDateProblem('2024-02-29', TODAY)).toBeNull()
    expect(reportDateProblem('1900-01-01', TODAY)).toBeNull()
  })

  it('rejects a day after today, however far ahead', () => {
    expect(reportDateProblem('2026-12-08', TODAY)).toBe('The date cannot be in the future.')
    expect(reportDateProblem('9999-12-31', TODAY)).toBe('The date cannot be in the future.')
  })

  it('judges "today" as the date it is given, so the zone decides, not the string', () => {
    expect(reportDateProblem('2026-12-07', '2026-12-06')).toBe('The date cannot be in the future.')
    expect(reportDateProblem('2026-12-07', '2026-12-07')).toBeNull()
  })

  it('asks for a date when there is none', () => {
    expect(reportDateProblem('', TODAY)).toBe('Choose a date.')
  })

  it.each(['2026-02-30', '2026-13-01', '2027-02-29', '2026-1-5', '20261203', '12/03/2026', '1899-12-31', '0002-12-05'])(
    'rejects %s as not a valid date',
    (value) => {
      expect(reportDateProblem(value, TODAY)).toBe('Enter a valid date on or after 1900-01-01.')
    },
  )
})

describe('formatPeriodRange', () => {
  it('shows one date for a single day and both ends for a range', () => {
    const one = formatPeriodRange('2026-12-03', '2026-12-03')
    const range = formatPeriodRange('2026-12-01', '2026-12-03')

    expect(one).not.toContain('–')
    expect(range.split(' – ')).toHaveLength(2)
    expect(range.startsWith(formatPeriodRange('2026-12-01', '2026-12-01'))).toBe(true)
    expect(range.endsWith(one)).toBe(true)
  })

  it('does not shift the calendar day', () => {
    // Formatted at UTC, so a month's first day is never shown as the last of the previous one.
    expect(formatPeriodRange('2026-03-01', '2026-03-01')).toMatch(/\b1\b/)
  })
})

describe('summaryStats', () => {
  it('shows all four figures, in a fixed order, with units', () => {
    expect(summaryStats(summary())).toEqual([
      { key: 'highest', label: 'Highest', value: '180', unit: 'mg/dL' },
      { key: 'lowest', label: 'Lowest', value: '60', unit: 'mg/dL' },
      { key: 'average', label: 'Average', value: '120.0', unit: 'mg/dL' },
      { key: 'count', label: 'Readings', value: '3', unit: '' },
    ])
  })

  it('shows the average with one decimal, exactly as the server rounded it', () => {
    const average = summaryStats(summary({ average: 131.7 })).find((s) => s.key === 'average')
    expect(average?.value).toBe('131.7')
    expect(summaryStats(summary({ average: 100.1 })).find((s) => s.key === 'average')?.value).toBe('100.1')
  })

  it('shows a dash, never zero, for an empty period, and a zero count', () => {
    const stats = summaryStats(summary({ highest: null, lowest: null, average: null, count: 0 }))

    expect(stats.map((s) => s.value)).toEqual(['—', '—', '—', '0'])
    expect(stats.map((s) => s.unit)).toEqual(['', '', '', ''])
  })

  it('uses the singular for one reading', () => {
    expect(summaryStats(summary({ count: 1 })).find((s) => s.key === 'count')).toMatchObject({
      label: 'Reading',
      value: '1',
    })
  })
})

describe('PERIODS', () => {
  it('lists the day, month to date and previous month, each with its own empty message', () => {
    expect(PERIODS.map((p) => p.key)).toEqual(['today', 'monthToDate', 'previousMonth'])
    expect(new Set(PERIODS.map((p) => p.label)).size).toBe(3)
    expect(new Set(PERIODS.map((p) => p.emptyTitle)).size).toBe(3)
  })

  it('keeps the existing wording for the periods that already existed', () => {
    expect(PERIODS.find((p) => p.key === 'monthToDate')).toMatchObject({
      label: 'Month to date',
      emptyTitle: 'No readings in month to date',
    })
    expect(PERIODS.find((p) => p.key === 'previousMonth')).toMatchObject({
      label: 'Previous month',
      emptyTitle: 'No readings in previous month',
    })
  })
})
