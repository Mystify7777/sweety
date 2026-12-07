import type { ReactNode } from 'react'

interface InputProps {
  id: string
  'aria-invalid': true | undefined
  'aria-describedby': string | undefined
}

interface FieldProps {
  id: string
  label: string
  error?: string
  hint?: string
  children: (props: InputProps) => ReactNode
}

/** Label + control + hint/error, wired together for assistive tech. */
export function Field({ id, label, error, hint, children }: FieldProps) {
  const messageId = error || hint ? `${id}-message` : undefined

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': messageId,
      })}
      {error ? (
        <p id={messageId} className="field-error">
          {error}
        </p>
      ) : hint ? (
        <p id={messageId} className="field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  )
}
