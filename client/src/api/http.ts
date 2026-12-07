import { getToken, TokenStorageError } from '../auth/tokenStorage.ts'
import { getClientTimeZone } from '../lib/dates.ts'

// All HTTP lives here. Components and feature modules call `request`, never
// `fetch`, so base URL, auth header, time zone and error handling stay in one
// place. In development Vite proxies `/api` to the backend (vite.config.ts).
const API_BASE = String(import.meta.env.VITE_API_URL ?? '/api').replace(
  /\/+$/,
  '',
)

const NETWORK_MESSAGE =
  'Unable to reach the server. Check your connection and try again.'

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiError || error instanceof TokenStorageError
    ? error.message
    : 'Something went wrong. Please try again.'
}

// Called when an authenticated request is rejected with 401 (expired or
// invalid token). The auth provider registers it to end the session.
let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: Record<string, string | number | undefined>
  /** Attach the bearer token and X-Timezone. Default true. */
  authenticated?: boolean
  signal?: AbortSignal
}

interface Envelope<T> {
  success?: boolean
  message?: string
  data?: T
}

function fallbackMessage(status: number): string {
  if (status === 401) return 'Your session is no longer valid.'
  if (status >= 500) return 'The server had a problem. Please try again.'
  return 'The request could not be completed.'
}

function buildUrl(path: string, query: RequestOptions['query']): string {
  const params = new URLSearchParams()

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }

  const search = params.toString()
  return `${API_BASE}${path}${search ? `?${search}` : ''}`
}

/** Sends a request and returns the envelope's `data`, or throws ApiError. */
export async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { method = 'GET', body, query, authenticated = true, signal } = options

  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  const token = authenticated ? getToken() : null
  if (authenticated) {
    if (token) headers.Authorization = `Bearer ${token}`
    // The backend uses this to decide what "today" is for the no-future-dates rule.
    headers['X-Timezone'] = getClientTimeZone()
  }

  let response: Response
  try {
    response = await fetch(buildUrl(path, query), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new ApiError(0, NETWORK_MESSAGE)
  }

  let payload: Envelope<T> | null = null
  try {
    payload = (await response.json()) as Envelope<T>
  } catch {
    payload = null
  }

  if (!response.ok || !payload?.success) {
    // Only end the session if the rejected token is still the current one;
    // a late response after logout or re-login must not log anyone out.
    if (response.status === 401 && authenticated && token === getToken()) {
      unauthorizedHandler?.()
    }

    throw new ApiError(
      response.status,
      payload?.message || fallbackMessage(response.status),
    )
  }

  return payload.data as T
}
