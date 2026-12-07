import type { ReactNode } from 'react'

interface ErrorStateProps {
  title?: string
  message: string
  onRetry?: () => void
  /** Extra actions shown next to the retry button. */
  children?: ReactNode
}

export default function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
  children,
}: ErrorStateProps) {
  return (
    <div className="state state-error" role="alert">
      <h3>{title}</h3>
      <p>{message}</p>
      {(onRetry || children) && (
        <div className="actions state-actions">
          {onRetry && (
            <button type="button" className="primary" onClick={onRetry}>
              Try again
            </button>
          )}
          {children}
        </div>
      )}
    </div>
  )
}
