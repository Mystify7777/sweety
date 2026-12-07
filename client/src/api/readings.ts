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
