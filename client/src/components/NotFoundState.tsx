import type { ReactNode } from 'react'

interface NotFoundStateProps {
  title?: string
  message: string
  children?: ReactNode
}

/** For something that no longer exists, e.g. a reading deleted elsewhere. */
export default function NotFoundState({
  title = 'Not found',
  message,
  children,
}: NotFoundStateProps) {
  return (
    <div className="state state-notfound">
      <h3>{title}</h3>
      <p>{message}</p>
      {children && <div className="actions state-actions">{children}</div>}
    </div>
  )
}
