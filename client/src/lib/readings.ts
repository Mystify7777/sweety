import type { ReadingInput, ReadingSlot } from '../api/types.ts'
import { isValidCalendarDate, MIN_DATE } from './dates.ts'

// Keep in sync with the backend (server/src/modules/readings/readings.schemas.ts).
export const MIN_READING_VALUE = 40
export const MAX_READING_VALUE = 600

export const SLOT_LABELS: Record<ReadingSlot, string> = {
  MORNING: 'Morning (fasting)',
  AFTER_BREAKFAST: 'After breakfast',
  AFTER_LUNCH: 'After lunch',
  AFTER_DINNER: 'After dinner',
}

export interface ReadingFormValues {
  date: string
  slot: ReadingSlot
  /** Raw text from the input. */
  value: string
}

export type ReadingFieldErrors = Partial<Record<keyof ReadingFormValues, string>>

export function validateReadingForm(
  values: ReadingFormValues,
  today: string,
): { errors: ReadingFieldErrors; input: ReadingInput | null } {
  const errors: ReadingFieldErrors = {}

  if (!values.date) {
    errors.date = 'Choose a date.'
  } else if (!isValidCalendarDate(values.date)) {
    errors.date = `Enter a valid date on or after ${MIN_DATE}.`
  } else if (values.date > today) {
    errors.date = 'The date cannot be in the future.'
  }

  const text = values.value.trim()
  const value = Number(text)
  if (!text) {
    errors.value = 'Enter the glucose value.'
  } else if (!/^\d+$/.test(text)) {
    errors.value = 'Enter a whole number, for example 110.'
  } else if (value < MIN_READING_VALUE || value > MAX_READING_VALUE) {
    errors.value = `Value must be between ${MIN_READING_VALUE} and ${MAX_READING_VALUE} mg/dL.`
  }

  if (Object.keys(errors).length > 0) return { errors, input: null }

  return {
    errors,
    input: { date: values.date, slot: values.slot, value },
  }
}
