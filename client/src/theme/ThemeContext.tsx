import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, type ReactNode } from 'react'
import {
  applyTheme,
  createThemePreference,
  persistTheme,
  readStoredTheme,
  subscribeToSystemTheme,
  updateThemePreference,
  type ThemeRevealOrigin,
  type Theme,
} from './ThemePreference.ts'

interface ThemeContextValue {
  theme: Theme
  toggleTheme: (origin: ThemeRevealOrigin) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function getInitialPreference() {
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  return createThemePreference(readStoredTheme(), systemTheme)
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const revealOrigin = useRef<ThemeRevealOrigin | undefined>(undefined)
  const [preference, dispatch] = useReducer(
    updateThemePreference,
    undefined,
    getInitialPreference,
  )
  const { theme, followsSystem } = preference

  // A layout effect runs after React commits and before the browser paints.
  useLayoutEffect(() => {
    const origin = revealOrigin.current
    revealOrigin.current = undefined
    applyTheme(theme, origin)
  }, [theme])

  useEffect(() => {
    if (!followsSystem) return
    return subscribeToSystemTheme((systemTheme) => {
      dispatch({ type: 'system-change', theme: systemTheme })
    })
  }, [followsSystem])

  const toggleTheme = useCallback((origin: ThemeRevealOrigin) => {
    const nextTheme = theme === 'light' ? 'dark' : 'light'
    revealOrigin.current = origin
    dispatch({ type: 'manual-change', theme: nextTheme })
    persistTheme(nextTheme)
  }, [theme])
  const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme])

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('useTheme must be used within ThemeProvider')
  return context
}
