import { request } from './http.ts'
import type { Reports } from './types.ts'

/**
 * Report periods and summaries. The server decides "today" from the
 * `X-Timezone` header that `request` already sends, so period boundaries here
 * match the ones used by the readings API.
 */
export function getReports(signal?: AbortSignal): Promise<Reports> {
  return request<Reports>('/reports', { signal })
}
