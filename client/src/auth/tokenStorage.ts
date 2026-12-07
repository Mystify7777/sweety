// The API issues a bearer token in the response body (no cookies), so the
// client has to keep it. localStorage survives reloads and new tabs; the
// trade-off is that script running on the page could read it, which is why
// the app renders no untrusted HTML.

const TOKEN_KEY = 'sweety.accessToken'

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

/**
 * Saves the token and reports whether it really persisted. Requests read the
 * token back from storage, so a session that could not be saved cannot work
 * and must never be presented as signed in.
 */
export function setToken(token: string): boolean {
  try {
    localStorage.setItem(TOKEN_KEY, token)
    return localStorage.getItem(TOKEN_KEY) === token
  } catch {
    return false
  }
}

/** Thrown when sign-in succeeded on the server but the token could not be kept. */
export class TokenStorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TokenStorageError'
  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Nothing to clear.
  }
}

export { TOKEN_KEY }
