import { request } from './http.ts'
import type {
  Reading,
  ReadingFilters,
  ReadingInput,
  ReadingList,
  ReadingPatch,
} from './types.ts'

export function listReadings(params: {
  filters: ReadingFilters
  limit: number
  offset: number
  signal?: AbortSignal
}): Promise<ReadingList> {
  const { filters, limit, offset, signal } = params

  return request<ReadingList>('/readings', {
    query: {
      from: filters.from,
      to: filters.to,
      slot: filters.slot,
      limit,
      offset,
    },
    signal,
  })
}

// The API's maximum page size (server/src/modules/readings/readings.schemas.ts).
const EXPORT_PAGE_SIZE = 100

/**
 * Fetches every reading that matches `filters` by walking the paginated list
 * endpoint. Readings are keyed by id, so a reading that shifts between pages
 * because data changed mid-export is never duplicated.
 */
export async function listAllReadings(
  filters: ReadingFilters,
  signal?: AbortSignal,
): Promise<Reading[]> {
  const byId = new Map<string, Reading>()
  let offset = 0

  for (;;) {
    const page = await listReadings({ filters, limit: EXPORT_PAGE_SIZE, offset, signal })

    for (const reading of page.readings) byId.set(reading.id, reading)
    offset += page.readings.length

    if (page.readings.length === 0 || offset >= page.pagination.total) break
  }

  return [...byId.values()]
}

export async function createReading(input: ReadingInput): Promise<Reading> {
  const data = await request<{ reading: Reading }>('/readings', {
    method: 'POST',
    body: input,
  })
  return data.reading
}

export async function updateReading(
  id: string,
  patch: ReadingPatch,
): Promise<Reading> {
  const data = await request<{ reading: Reading }>(`/readings/${id}`, {
    method: 'PATCH',
    body: patch,
  })
  return data.reading
}

export async function deleteReading(id: string): Promise<void> {
  await request<{ id: string }>(`/readings/${id}`, { method: 'DELETE' })
}
