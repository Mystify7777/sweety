import type { ReactNode } from 'react'

export type BannerKind = 'success' | 'error' | 'warning' | 'info'

const ICONS: Record<BannerKind, string> = {
  success: '✓',
  error: '!',
  warning: '!',
  info: 'i',
}

interface StatusBannerProps {
  kind: BannerKind
  children: ReactNode
  onDismiss?: () => void
}

/**
 * Inline message. Errors are announced immediately (`alert`); everything else
 * is announced politely (`status`). The icon keeps the meaning visible
 * without relying on color alone.
 */
export default function StatusBanner({ kind, children, onDismiss }: StatusBannerProps) {
  return (
    <div className={`banner banner-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <span className="banner-icon" aria-hidden="true">
        {ICONS[kind]}
      </span>
      <div className="banner-body">{children}</div>
      {onDismiss && (
        <button type="button" className="banner-dismiss" onClick={onDismiss} aria-label="Dismiss message">
          ×
        </button>
      )}
    </div>
  )
}
