import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import {
  createThemePreference,
  persistTheme,
  readStoredTheme,
  subscribeToSystemTheme,
  updateThemePreference,
  type Theme,
} from './ThemePreference.ts'

interface ThemeContextValue {
  theme: Theme
  toggleTheme: (origin?: HTMLElement) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function getInitialPreference() {
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  return createThemePreference(readStoredTheme(), systemTheme)
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, dispatch] = useReducer(
    updateThemePreference,
    undefined,
    getInitialPreference,
  )
  const { theme, followsSystem } = preference

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
  }, [theme])

  useEffect(() => {
    if (!followsSystem) return
    return subscribeToSystemTheme((systemTheme) => {
      dispatch({ type: 'system-change', theme: systemTheme })
    })
  }, [followsSystem])

  const toggleTheme = useCallback((origin?: HTMLElement) => {
    const nextTheme = theme === 'light' ? 'dark' : 'light'
    const root = document.documentElement
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const startViewTransition = (document as Document & {
      startViewTransition?: (update: () => void) => { finished: Promise<void> }
    }).startViewTransition

    if (!startViewTransition || reducedMotion) {
      dispatch({ type: 'manual-change', theme: nextTheme })
      persistTheme(nextTheme)
      return
    }

    const bounds = origin?.getBoundingClientRect()
    const x = bounds ? bounds.left + bounds.width / 2 : window.innerWidth / 2
    const y = bounds ? bounds.top + bounds.height / 2 : 0
    const radius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    )

    root.style.setProperty('--theme-reveal-x', `${x}px`)
    root.style.setProperty('--theme-reveal-y', `${y}px`)
    root.style.setProperty('--theme-reveal-radius', `${radius}px`)

    const transition = startViewTransition.call(document, () => {
      flushSync(() => {
        root.dataset.theme = nextTheme
        root.style.colorScheme = nextTheme
        dispatch({ type: 'manual-change', theme: nextTheme })
      })
    })
    persistTheme(nextTheme)
    void transition.finished.then(() => {
      root.style.removeProperty('--theme-reveal-x')
      root.style.removeProperty('--theme-reveal-y')
      root.style.removeProperty('--theme-reveal-radius')
    }, () => {
      root.style.removeProperty('--theme-reveal-x')
      root.style.removeProperty('--theme-reveal-y')
      root.style.removeProperty('--theme-reveal-radius')
    })
  }, [theme])
  const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme])

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('useTheme must be used within ThemeProvider')
  return context
}
