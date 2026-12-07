export type Theme = 'light' | 'dark'

export interface ThemePreference {
  theme: Theme
  followsSystem: boolean
}

export type ThemePreferenceAction =
  | { type: 'system-change'; theme: Theme }
  | { type: 'manual-change'; theme: Theme }

export function createThemePreference(
  storedTheme: Theme | null,
  systemTheme: Theme,
): ThemePreference {
  return {
    theme: storedTheme ?? systemTheme,
    followsSystem: storedTheme === null,
  }
}

export function updateThemePreference(
  preference: ThemePreference,
  action: ThemePreferenceAction,
): ThemePreference {
  if (action.type === 'manual-change') {
    return { theme: action.theme, followsSystem: false }
  }

  return preference.followsSystem
    ? { ...preference, theme: action.theme }
    : preference
}

export function readStoredTheme(): Theme | null {
  try {
    const saved = window.localStorage.getItem('sweety-theme')
    return saved === 'light' || saved === 'dark' ? saved : null
  } catch {
    return null
  }
}

export function persistTheme(theme: Theme): void {
  try {
    window.localStorage.setItem('sweety-theme', theme)
  } catch {
    // Theme selection still works for this session when storage is disabled.
  }
}

export function subscribeToSystemTheme(onChange: (theme: Theme) => void): () => void {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const handleChange = (event: MediaQueryListEvent) => {
    onChange(event.matches ? 'dark' : 'light')
  }

  media.addEventListener('change', handleChange)
  return () => media.removeEventListener('change', handleChange)
}
