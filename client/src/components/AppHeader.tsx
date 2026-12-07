import type { User } from '../api/types.ts'
import ThemeToggle from './ThemeToggle.tsx'

export type View = 'readings' | 'reports'

interface AppHeaderProps {
  user: User
  view: View
  onNavigate: (view: View) => void
  onLogout: () => void
}

export default function AppHeader({ user, view, onNavigate, onLogout }: AppHeaderProps) {
  const item = (target: View, label: string) => (
    <button
      type="button"
      className={view === target ? 'nav-item active' : 'nav-item'}
      aria-current={view === target ? 'page' : undefined}
      onClick={() => onNavigate(target)}
    >
      {label}
    </button>
  )

  return (
    <header className="topbar">
      <h1>Sweety</h1>
      <nav className="nav" aria-label="Main">
        {item('readings', 'Readings')}
        {item('reports', 'Reports')}
      </nav>
      <div className="topbar-user">
        <span>{user.name}</span>
        <ThemeToggle />
        <button type="button" onClick={onLogout}>
          Log out
        </button>
      </div>
    </header>
  )
}
