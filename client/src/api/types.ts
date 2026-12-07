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
