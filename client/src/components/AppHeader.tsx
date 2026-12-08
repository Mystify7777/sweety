import type { User } from '../api/types.ts'
import ThemeToggle from './ThemeToggle.tsx'
import { useState } from 'react'
import { getNotifications, markNotificationRead, type Notification } from '../api/doctor.ts'

export type View = 'readings' | 'reports' | 'care' | 'profile' | 'governance'

interface AppHeaderProps {
  user: User
  view: View
  onNavigate: (view: View) => void
  onLogout: () => void
}

export default function AppHeader({ user, view, onNavigate, onLogout }: AppHeaderProps) {
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [notificationError, setNotificationError] = useState('')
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

  async function toggleNotifications() {
    const next = !notificationsOpen
    setNotificationsOpen(next)
    if (next) {
      try { setNotifications((await getNotifications()).notifications); setNotificationError('') }
      catch { setNotificationError('Notifications could not be loaded.') }
    }
  }

  async function markRead(notification: Notification) {
    if (notification.readAt) return
    try {
      await markNotificationRead(notification.id)
      setNotifications((items) => items.map((item) => item.id === notification.id ? { ...item, readAt: new Date().toISOString() } : item))
    } catch { setNotificationError('Notification could not be updated.') }
  }

  return (
    <header className="topbar">
      <h1>Sweety</h1>
      <nav className="nav" aria-label="Main">
        {user.role === 'PATIENT' && <>{item('readings', 'Readings')}{item('reports', 'Reports')}{item('care', 'Doctor care')}{item('profile', 'Profile')}</>}
        {user.role === 'DOCTOR' && item('care', 'Patients')}
        {user.role === 'ADMIN' && item('governance', 'Governance')}
      </nav>
      <div className="topbar-user">
        <span>{user.name}</span>
        <div className="notification-area">
          <button className="secondary notification-toggle" type="button" onClick={() => void toggleNotifications()}>Notifications</button>
          {notificationsOpen && <div className="notification-popover" role="region" aria-label="Notifications">
            {notificationError && <p className="error-text">{notificationError}</p>}
            {notifications.length === 0 ? <p className="muted">No notifications.</p> : notifications.map((notice) => <button className={notice.readAt ? 'notification-item read' : 'notification-item'} key={notice.id} onClick={() => void markRead(notice)}>
              <strong>{notice.type.replaceAll('_', ' ').toLowerCase()}</strong><small>{new Date(notice.createdAt).toLocaleString()}</small>
            </button>)}
          </div>}
        </div>
        <ThemeToggle />
        <button type="button" onClick={onLogout}>
          Log out
        </button>
      </div>
    </header>
  )
}
