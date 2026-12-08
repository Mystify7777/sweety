/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyTheme,
  createThemePreference,
  persistTheme,
  readStoredTheme,
  subscribeToSystemTheme,
  updateThemePreference,
} from './ThemePreference.ts'

const themeInitScript = readFileSync(new URL('../../public/theme-init.js', import.meta.url), 'utf8')

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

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

  it.each([
    { storedTheme: 'dark', systemTheme: 'light', expected: 'dark' },
    { storedTheme: null, systemTheme: 'dark', expected: 'dark' },
    { storedTheme: 'invalid', systemTheme: 'light', expected: 'light' },
  ] as const)('keeps initial theme selection consistent with theme-init.js', ({ storedTheme, systemTheme, expected }) => {
    const getItem = vi.fn(() => storedTheme)
    const matchMedia = vi.fn(() => ({ matches: systemTheme === 'dark' }))
    const browserWindow = { localStorage: { getItem }, matchMedia }
    const root = { dataset: {} as Record<string, string>, style: { colorScheme: '' } }
    const themeMeta = { setAttribute: vi.fn() }
    const documentStub = { documentElement: root, querySelectorAll: () => [themeMeta] }
    vi.stubGlobal('window', browserWindow)

    const systemPreference = createThemePreference(readStoredTheme(), systemTheme)
    runInNewContext(themeInitScript, { window: browserWindow, document: documentStub })

    expect(systemPreference.theme).toBe(expected)
    expect(root.dataset.theme).toBe(systemPreference.theme)
    expect(root.style.colorScheme).toBe(systemPreference.theme)
    expect(getItem).toHaveBeenNthCalledWith(1, 'sweety-theme')
    expect(getItem).toHaveBeenNthCalledWith(2, 'sweety-theme')
    expect(themeMeta.setAttribute).toHaveBeenCalledWith(
      'content',
      expected === 'dark' ? '#111D1A' : '#F6F4EC',
    )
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

  it('clears stale switch timers on rapid changes and when reduced motion is enabled', () => {
    vi.useFakeTimers()
    const root = { dataset: {} as Record<string, string>, style: { colorScheme: '' } }
    let reducedMotion = false
    vi.stubGlobal('document', { documentElement: root, querySelectorAll: () => [] })
    vi.stubGlobal('window', { matchMedia: () => ({ matches: reducedMotion }) })

    applyTheme('light')
    expect(root.dataset).toEqual({ theme: 'light' })

    applyTheme('dark')
    expect(root.dataset).toEqual({ theme: 'dark', themeSwitching: '' })
    expect(root.style.colorScheme).toBe('dark')
    vi.advanceTimersByTime(300)

    applyTheme('light')
    expect(root.dataset).toEqual({ theme: 'light', themeSwitching: '' })
    vi.advanceTimersByTime(150)
    expect(root.dataset.themeSwitching).toBe('')

    reducedMotion = true
    applyTheme('dark')
    expect(root.dataset).toEqual({ theme: 'dark', themeSwitching: '' })
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(1000)
    expect(root.dataset).toEqual({ theme: 'dark' })
  })
})
