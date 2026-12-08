// Types mirror the backend contract (server/src/modules/{auth,readings}).

export const READING_SLOTS = [
  'MORNING',
  'AFTER_BREAKFAST',
  'AFTER_LUNCH',
  'AFTER_DINNER',
] as const

export type ReadingSlot = (typeof READING_SLOTS)[number]

export interface User {
  id: string
  name: string
  email: string
  role: 'PATIENT' | 'DOCTOR' | 'ADMIN'
  gender?: 'FEMALE' | 'MALE' | 'SELF_DESCRIBE' | 'PREFER_NOT_TO_SAY' | null
  genderDescription?: string | null
  /** ISO calendar date (`YYYY-MM-DD`); only returned to the account owner. */
  dateOfBirth?: string | null
  createdAt: string
}

export interface AuthResult {
  user: User
  token: string
}

export interface Reading {
  id: string
  /** Calendar date, `YYYY-MM-DD`. Never converted through a time zone. */
  date: string
  slot: ReadingSlot
  /** Whole mg/dL. */
  value: number
  createdAt: string
  updatedAt: string
}

export interface ReadingInput {
  date: string
  slot: ReadingSlot
  value: number
}

export type ReadingPatch = Partial<ReadingInput>

export interface Pagination {
  total: number
  limit: number
  offset: number
}

export interface ReadingList {
  readings: Reading[]
  pagination: Pagination
}

export interface ReadingFilters {
  /** `YYYY-MM-DD` or empty. */
  from: string
  /** `YYYY-MM-DD` or empty. */
  to: string
  slot: ReadingSlot | ''
}

// Types mirror server/src/modules/reports.

export interface ReportSummary {
  /** First day of the period, inclusive (`YYYY-MM-DD`). */
  from: string
  /** Last day of the period, inclusive (`YYYY-MM-DD`). */
  to: string
  highest: number | null
  lowest: number | null
  /** Mean rounded to one decimal, or null for an empty period. */
  average: number | null
  count: number
}

export interface Reports {
  timezone: string
  today: ReportSummary
  monthToDate: ReportSummary
  previousMonth: ReportSummary
}

/** The daily report for a selected date also carries that day's readings, morning first. */
export interface DailyReportSummary extends ReportSummary {
  readings: Reading[]
}

/**
 * `GET /reports?date=`: the same periods anchored on a selected day. `today` is
 * that day, `monthToDate` runs from the 1st of its month through it, and
 * `previousMonth` is the whole calendar month before its month.
 */
export interface SelectedDateReports extends Omit<Reports, 'today'> {
  date: string
  today: DailyReportSummary
}
