import { useState, type FormEvent } from 'react'
import { ApiError, errorMessage } from '../api/http.ts'
import { READING_SLOTS, type Reading, type ReadingSlot } from '../api/types.ts'
import { getClientTimeZone, MIN_DATE, todayIn } from '../lib/dates.ts'
import {
  MAX_READING_VALUE,
  MIN_READING_VALUE,
  SLOT_LABELS,
  validateReadingForm,
  type ReadingFieldErrors,
  type ReadingFormValues,
} from '../lib/readings.ts'
import type { ReadingInput } from '../api/types.ts'
import { Field } from './Field.tsx'
import NotFoundState from './NotFoundState.tsx'
import StatusBanner from './StatusBanner.tsx'

interface ReadingFormProps {
  /** Present when editing an existing reading. */
  reading?: Reading
  /** Resolves on success; rejects with an ApiError to show inline. */
  onSubmit: (input: ReadingInput) => Promise<void>
  onCancel: () => void
}

export default function ReadingForm({ reading, onSubmit, onCancel }: ReadingFormProps) {
  const timeZone = getClientTimeZone()
  const today = todayIn(timeZone)

  const [values, setValues] = useState<ReadingFormValues>({
    date: reading?.date ?? today,
    slot: reading?.slot ?? 'MORNING',
    value: reading ? String(reading.value) : '',
  })
  const [errors, setErrors] = useState<ReadingFieldErrors>({})
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [missing, setMissing] = useState(false)

  const isEdit = Boolean(reading)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return

    // Recompute "today" at submit time so a form left open past midnight is
    // still checked correctly.
    const { errors: found, input } = validateReadingForm(values, todayIn(timeZone))
    setErrors(found)
    setFormError('')
    if (!input) return

    setSubmitting(true)
    try {
      await onSubmit(input)
    } catch (error) {
      // Edited from another device or tab and deleted there: nothing to save to.
      if (isEdit && error instanceof ApiError && error.status === 404) {
        setMissing(true)
      } else {
        setFormError(errorMessage(error))
      }
      setSubmitting(false)
    }
  }

  if (missing) {
    return (
      <div className="card reading-form">
        <NotFoundState
          title="Reading not found"
          message="This reading no longer exists. It may have been deleted on another device."
        >
          <button type="button" className="primary" onClick={onCancel}>
            Back to readings
          </button>
        </NotFoundState>
      </div>
    )
  }

  return (
    <form className="card reading-form" onSubmit={handleSubmit} noValidate>
      <h2>{isEdit ? 'Edit reading' : 'Add reading'}</h2>

      <div className="form-grid">
        <Field id="reading-date" label="Date" error={errors.date}>
          {(props) => (
            <input
              {...props}
              type="date"
              min={MIN_DATE}
              max={today}
              value={values.date}
              onChange={(e) => setValues({ ...values, date: e.target.value })}
            />
          )}
        </Field>

        <Field id="reading-slot" label="Time of day" error={errors.slot}>
          {(props) => (
            <select
              {...props}
              value={values.slot}
              onChange={(e) =>
                setValues({ ...values, slot: e.target.value as ReadingSlot })
              }
            >
              {READING_SLOTS.map((slot) => (
                <option key={slot} value={slot}>
                  {SLOT_LABELS[slot]}
                </option>
              ))}
            </select>
          )}
        </Field>

        <Field
          id="reading-value"
          label="Glucose (mg/dL)"
          error={errors.value}
          hint={`${MIN_READING_VALUE}–${MAX_READING_VALUE} mg/dL`}
        >
          {(props) => (
            <input
              {...props}
              className="mono"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              value={values.value}
              onChange={(e) => setValues({ ...values, value: e.target.value })}
            />
          )}
        </Field>
      </div>

      {formError && <StatusBanner kind="error">{formError}</StatusBanner>}

      <div className="actions">
        <button type="submit" className="primary" disabled={submitting}>
          {submitting ? 'Saving…' : isEdit ? 'Save changes' : 'Add reading'}
        </button>
        <button type="button" onClick={onCancel} disabled={submitting}>
          Cancel
        </button>
      </div>
    </form>
  )
}
