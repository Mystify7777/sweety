import type { User } from '../api/types.ts'
import ThemeToggle from './ThemeToggle.tsx'
import { useEffect, useRef, useState } from 'react'
import { getNotifications, markNotificationRead, type Notification } from '../api/doctor.ts'

export type View = 'readings' | 'reports' | 'care' | 'profile' | 'governance'

interface AppHeaderProps {
  user: User
  view: View
  onNavigate: (view: View) => void
  onLogout: () => void
}

interface NotificationPosition {
  top: number
  left: number
  width: number
}

export default function AppHeader({ user, view, onNavigate, onLogout }: AppHeaderProps) {
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [notificationError, setNotificationError] = useState('')
  const [notificationPosition, setNotificationPosition] = useState<NotificationPosition | null>(null)
  const notificationButton = useRef<HTMLButtonElement>(null)
  const notificationPopover = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!notificationsOpen) return

    function updatePosition() {
      const button = notificationButton.current
      const popover = notificationPopover.current
      if (!button || !popover) return

      const margin = 8
      const viewportWidth = window.innerWidth
      const viewportHeight = window.innerHeight
      const width = Math.max(1, Math.min(352, viewportWidth - margin * 2))
      const height = Math.max(1, Math.min(popover.scrollHeight, viewportHeight - margin * 2))
      const anchor = button.getBoundingClientRect()
      const left = Math.max(margin, Math.min(anchor.right - width, viewportWidth - width - margin))
      let top = anchor.bottom + margin
      if (top + height > viewportHeight - margin) top = anchor.top - height - margin
      top = Math.max(margin, Math.min(top, viewportHeight - height - margin))

      setNotificationPosition((current) => (
        current?.top === top && current.left === left && current.width === width
          ? current
          : { top, left, width }
      ))
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [notificationError, notifications, notificationsOpen])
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
    setNotificationPosition(null)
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
        <span className="topbar-name">{user.name}</span>
        <div className="notification-area">
          <button
            ref={notificationButton}
            className="secondary notification-toggle"
            type="button"
            aria-expanded={notificationsOpen}
            aria-controls={notificationsOpen ? 'notifications-popover' : undefined}
            onClick={() => void toggleNotifications()}
          >
            Notifications
          </button>
          {notificationsOpen && <div
            ref={notificationPopover}
            className="notification-popover"
            id="notifications-popover"
            role="region"
            aria-label="Notifications"
            style={notificationPosition
              ? { top: `${notificationPosition.top}px`, left: `${notificationPosition.left}px`, width: `${notificationPosition.width}px` }
              : { visibility: 'hidden' }}
          >
            {notificationError && <p className="error-text">{notificationError}</p>}
            {notifications.length === 0 ? <p className="muted">No notifications.</p> : notifications.map((notice) => <button className={notice.readAt ? 'notification-item read' : 'notification-item'} key={notice.id} onClick={() => void markRead(notice)}>
              <strong>{notice.type.replaceAll('_', ' ').toLowerCase()}</strong><small>{new Date(notice.createdAt).toLocaleString()}</small>
            </button>)}
          </div>}
        </div>
        <ThemeToggle />
        <button type="button" className="logout-button" onClick={onLogout}>
          Log out
        </button>
      </div>
    </header>
  )
}
