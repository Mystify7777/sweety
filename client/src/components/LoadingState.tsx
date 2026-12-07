interface LoadingStateProps {
  label?: string
  /** Small, in-flow indicator for refreshing data that is already on screen. */
  inline?: boolean
}

export default function LoadingState({ label = 'Loading…', inline = false }: LoadingStateProps) {
  return (
    <div className={inline ? 'loading loading-inline' : 'loading'} role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}
