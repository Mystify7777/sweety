import { request } from './http.ts'
import type { Reports, SelectedDateReports } from './types.ts'

/**
 * Report periods and summaries. The server decides "today" from the
 * `X-Timezone` header that `request` already sends, so period boundaries here
 * match the ones used by the readings API.
 */
export function getReports(signal?: AbortSignal): Promise<Reports> {
  return request<Reports>('/reports', { signal })
}

/**
 * The same report as of a selected calendar day (`YYYY-MM-DD`, not in the
 * future). The daily period also returns that day's readings.
 */
export function getReportsForDate(date: string, signal?: AbortSignal): Promise<SelectedDateReports> {
  return request<SelectedDateReports>('/reports', { query: { date }, signal })
}
