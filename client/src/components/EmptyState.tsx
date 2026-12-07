import type { ReactNode } from 'react'

interface EmptyStateProps {
  title: string
  message?: string
  /** Usually a button that gets the person unstuck. */
  children?: ReactNode
}

export default function EmptyState({ title, message, children }: EmptyStateProps) {
  return (
    <div className="state">
      <h3>{title}</h3>
      {message && <p>{message}</p>}
      {children && <div className="actions state-actions">{children}</div>}
    </div>
  )
}
