import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import * as authApi from '../api/auth.ts'
import { ApiError, errorMessage, isAbortError, setUnauthorizedHandler } from '../api/http.ts'
import type { User } from '../api/types.ts'
import { clearToken, getToken, setToken, TOKEN_KEY, TokenStorageError } from './tokenStorage.ts'

export type AuthState =
  | { status: 'loading' }
  | { status: 'authenticated'; user: User }
  | { status: 'unauthenticated'; notice?: string }
  // The session could not be checked (network/server problem). The token is
  // kept so the person can retry instead of being signed out.
  | { status: 'error'; message: string }

interface AuthContextValue {
  state: AuthState
  login: (input: { email: string; password: string }) => Promise<void>
  register: (input: { name: string; email: string; password: string }) => Promise<void>
  logout: () => void
  retry: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

const SESSION_EXPIRED = 'Your session has expired. Please sign in again.'

const STORAGE_BLOCKED =
  'Your browser is blocking site storage, so Sweety cannot keep you signed in. ' +
  'Allow site data (or leave private browsing) and try again.'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(() =>
    getToken() ? { status: 'loading' } : { status: 'unauthenticated' },
  )
  const [attempt, setAttempt] = useState(0)

  // Restore the session from the stored token via GET /auth/me.
  useEffect(() => {
    if (!getToken()) return

    const controller = new AbortController()

    authApi
      .getMe(controller.signal)
      .then((user) => setState({ status: 'authenticated', user }))
      .catch((error: unknown) => {
        if (isAbortError(error)) return

        // 401: expired/invalid token (the global handler also reacts).
        // 404: the account no longer exists. Either way the token is useless.
        if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
          clearToken()
          setState({ status: 'unauthenticated', notice: SESSION_EXPIRED })
          return
        }

        setState({ status: 'error', message: errorMessage(error) })
      })

    return () => controller.abort()
  }, [attempt])

  // Any authenticated request rejected with 401 ends the session cleanly.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearToken()
      setState({ status: 'unauthenticated', notice: SESSION_EXPIRED })
    })
    return () => setUnauthorizedHandler(null)
  }, [])

  // Logging out in another tab logs out this one too.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === TOKEN_KEY && !event.newValue) {
        setState({ status: 'unauthenticated' })
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const login = useCallback(async (input: { email: string; password: string }) => {
    const { user, token } = await authApi.login(input)
    if (!setToken(token)) throw new TokenStorageError(STORAGE_BLOCKED)
    setState({ status: 'authenticated', user })
  }, [])

  const register = useCallback(
    async (input: { name: string; email: string; password: string }) => {
      const { user, token } = await authApi.register(input)
      if (!setToken(token)) {
        throw new TokenStorageError(
          'Your account was created, but your browser is blocking site storage, ' +
            'so Sweety cannot keep you signed in. Allow site data (or leave private ' +
            'browsing), then sign in.',
        )
      }
      setState({ status: 'authenticated', user })
    },
    [],
  )

  const logout = useCallback(() => {
    clearToken()
    setState({ status: 'unauthenticated' })
  }, [])

  const retry = useCallback(() => {
    setState({ status: 'loading' })
    setAttempt((n) => n + 1)
  }, [])

  const value = useMemo(
    () => ({ state, login, register, logout, retry }),
    [state, login, register, logout, retry],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>')
  return context
}
