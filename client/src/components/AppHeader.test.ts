/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { User } from '../api/types.ts'
import type { View } from './AppHeader.tsx'

vi.mock('./ThemeToggle.tsx', () => ({
  default: () => null,
}))

import AppHeader from './AppHeader.tsx'

const stylesheet = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

function renderHeader(role: User['role'], name: string, view: View): string {
  const user: User = {
    id: 'user-id',
    name,
    email: 'user@example.test',
    role,
    createdAt: '2026-01-01T00:00:00.000Z',
  }
  return renderToStaticMarkup(
    createElement(AppHeader, { user, view, onNavigate: () => undefined, onLogout: () => undefined }),
  )
}

describe('AppHeader', () => {
  it.each([
    { role: 'PATIENT' as const, view: 'reports' as const, labels: ['Readings', 'Reports', 'Doctor care', 'Profile'], active: 'Reports' },
    { role: 'DOCTOR' as const, view: 'care' as const, labels: ['Patients'], active: 'Patients' },
    { role: 'ADMIN' as const, view: 'governance' as const, labels: ['Governance'], active: 'Governance' },
  ])('shows the $role navigation and active destination', ({ role, view, labels, active }) => {
    const markup = renderHeader(role, 'Test User', view)
    const navigation = markup.match(/<nav class="nav" aria-label="Main">([\s\S]*?)<\/nav>/)?.[1] ?? ''
    const actualLabels = [...navigation.matchAll(/>([^<>]+)<\/button>/g)].map((match) => match[1])

    expect(actualLabels).toEqual(labels)
    expect(navigation).toContain(`aria-current="page">${active}</button>`)
  })

  it('exposes notification state accessibly', () => {
    const markup = renderHeader('PATIENT', 'Test User', 'readings')

    expect(markup).toMatch(/<button[^>]*class="secondary notification-toggle"[^>]*aria-expanded="false"[^>]*>Notifications<\/button>/)
  })

  it('keeps long usernames in an ellipsized header element', () => {
    const name = 'Dr. Alexandra N. Extraordinary-Long-Professional-Name'
    const markup = renderHeader('DOCTOR', name, 'care')
    const nameStyle = stylesheet.match(/\.topbar-name\s*\{([^}]+)\}/)?.[1] ?? ''

    expect(markup).toContain(`<span class="topbar-name">${name}</span>`)
    expect(nameStyle).toContain('min-width: 0')
    expect(nameStyle).toContain('text-overflow: ellipsis')
  })
})
