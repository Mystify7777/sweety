export type Theme = 'light' | 'dark'

export interface ThemeRevealOrigin {
  x: number
  y: number
}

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

// Keep in step with --bg in index.css and with public/theme-init.js.
const BROWSER_CHROME_COLOR: Record<Theme, string> = { light: '#F6F4EC', dark: '#111D1A' }
const THEME_COLOR_TOKENS = [
  '--bg',
  '--surface',
  '--text',
  '--text-muted',
  '--border',
  '--border-strong',
  '--sage',
  '--primary',
  '--on-primary',
  '--shadow',
  '--primary-hover',
  '--ring',
  '--success-bg',
  '--success-border',
  '--success-text',
  '--error-bg',
  '--error-border',
  '--error-text',
  '--warning-bg',
  '--warning-border',
  '--warning-text',
  '--info-bg',
  '--info-border',
  '--info-text',
  '--danger',
  '--slot-morning',
  '--slot-after_breakfast',
  '--slot-after_lunch',
  '--slot-after_dinner',
] as const

// Longer than the CSS transition, so the attribute is never removed mid-fade.
const SWITCH_WINDOW_MS = 450
const REVEAL_WINDOW_MS = 700
let switchTimer: ReturnType<typeof setTimeout> | undefined
let activeReveal: { outgoing: HTMLElement; incoming: HTMLElement } | undefined

function clearThemeTransition(root: HTMLElement): void {
  if (switchTimer !== undefined) {
    clearTimeout(switchTimer)
    switchTimer = undefined
  }
  activeReveal?.outgoing.remove()
  activeReveal?.incoming.remove()
  activeReveal = undefined
  delete root.dataset.themeSwitching
  delete root.dataset.themeRevealing
}

function createThemeSnapshot(theme: Theme, origin: ThemeRevealOrigin, className: string): HTMLElement {
  const snapshot = document.createElement('div')
  const body = document.body.cloneNode(true) as HTMLBodyElement
  const computedRoot = window.getComputedStyle(document.documentElement)

  body.querySelectorAll('script').forEach((script) => script.remove())
  body.querySelectorAll('.theme-reveal-outgoing, .theme-reveal-incoming').forEach((layer) => layer.remove())
  body.style.backgroundColor = 'transparent'
  snapshot.className = className
  snapshot.setAttribute('aria-hidden', 'true')
  snapshot.inert = true
  snapshot.dataset.theme = theme
  snapshot.style.colorScheme = theme
  snapshot.style.setProperty('--theme-reveal-x', `${origin.x}px`)
  snapshot.style.setProperty('--theme-reveal-y', `${origin.y}px`)
  snapshot.style.backgroundColor = 'var(--bg)'
  snapshot.style.color = 'var(--text)'

  for (const token of THEME_COLOR_TOKENS) {
    snapshot.style.setProperty(token, computedRoot.getPropertyValue(token))
  }

  snapshot.append(body)
  return snapshot
}

function finishReveal(root: HTMLElement, incoming: HTMLElement): void {
  if (activeReveal?.incoming !== incoming) return
  activeReveal.outgoing.remove()
  incoming.remove()
  activeReveal = undefined
  delete root.dataset.themeRevealing
  if (switchTimer !== undefined) {
    clearTimeout(switchTimer)
    switchTimer = undefined
  }
}

// The only runtime writer of the theme to the document. It is synchronous: the
// palette is correct even if the fade is skipped or interrupted.
export function applyTheme(theme: Theme, revealOrigin?: ThemeRevealOrigin): void {
  const root = document.documentElement
  const previous = root.dataset.theme

  if (previous !== theme) {
    clearThemeTransition(root)
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const canReveal = revealOrigin !== undefined
      && !reducedMotion
      && typeof CSS !== 'undefined'
      && CSS.supports('clip-path', 'circle(0 at 0 0)')

    if (canReveal) {
      const outgoing = createThemeSnapshot(previous === 'dark' ? 'dark' : 'light', revealOrigin, 'theme-reveal-outgoing')
      document.body.append(outgoing)
      root.dataset.theme = theme
      root.style.colorScheme = theme

      const incoming = createThemeSnapshot(theme, revealOrigin, 'theme-reveal-incoming')
      activeReveal = { outgoing, incoming }
      root.dataset.themeRevealing = ''
      incoming.addEventListener('animationend', () => finishReveal(root, incoming), { once: true })
      document.body.append(incoming)
      switchTimer = setTimeout(() => finishReveal(root, incoming), REVEAL_WINDOW_MS)
    } else if (previous) {
      root.dataset.themeSwitching = ''
      switchTimer = setTimeout(() => {
        delete root.dataset.themeSwitching
        switchTimer = undefined
      }, SWITCH_WINDOW_MS)
    }

    root.dataset.theme = theme
  }
  root.style.colorScheme = theme
  document
    .querySelectorAll('meta[name="theme-color"]')
    .forEach((meta) => meta.setAttribute('content', BROWSER_CHROME_COLOR[theme]))
}
