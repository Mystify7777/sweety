import { describe, expect, it, vi } from 'vitest'
import {
  createThemePreference,
  persistTheme,
  readStoredTheme,
  subscribeToSystemTheme,
  updateThemePreference,
} from './ThemePreference.ts'

describe('theme preference', () => {
  it('follows the system without writing a preference on first load', () => {
    const getItem = vi.fn(() => null)
    const setItem = vi.fn()
    vi.stubGlobal('window', { localStorage: { getItem, setItem } })

    const stored = readStoredTheme()
    const preference = createThemePreference(stored, 'dark')

    expect(preference).toEqual({ theme: 'dark', followsSystem: true })
    expect(getItem).toHaveBeenCalledWith('sweety-theme')
    expect(setItem).not.toHaveBeenCalled()
  })

  it('updates with system changes until a manual selection is made', () => {
    const initial = createThemePreference(null, 'light')
    const systemChange = updateThemePreference(initial, { type: 'system-change', theme: 'dark' })
    const manualChange = updateThemePreference(systemChange, { type: 'manual-change', theme: 'light' })
    const laterSystemChange = updateThemePreference(manualChange, { type: 'system-change', theme: 'dark' })

    expect(systemChange).toEqual({ theme: 'dark', followsSystem: true })
    expect(manualChange).toEqual({ theme: 'light', followsSystem: false })
    expect(laterSystemChange).toBe(manualChange)
  })

  it('uses a saved choice and persists only explicit manual selections', () => {
    const preference = createThemePreference('dark', 'light')
    const setItem = vi.fn()
    vi.stubGlobal('window', { localStorage: { setItem } })

    expect(preference).toEqual({ theme: 'dark', followsSystem: false })
    expect(setItem).not.toHaveBeenCalled()
    persistTheme('light')
    expect(setItem).toHaveBeenCalledWith('sweety-theme', 'light')
  })

  it('subscribes to system changes and removes the listener on cleanup', () => {
    let listener: ((event: MediaQueryListEvent) => void) | undefined
    const addEventListener = vi.fn((_type: string, callback: (event: MediaQueryListEvent) => void) => {
      listener = callback
    })
    const removeEventListener = vi.fn()
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ addEventListener, removeEventListener })),
    })
    const onChange = vi.fn()

    const cleanup = subscribeToSystemTheme(onChange)
    listener?.({ matches: true } as MediaQueryListEvent)
    cleanup()

    expect(onChange).toHaveBeenCalledWith('dark')
    expect(removeEventListener).toHaveBeenCalledWith('change', listener)
  })
})
