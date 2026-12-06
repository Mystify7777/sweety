import { z } from "zod";

import { ReadingSlot } from "../../generated/prisma/enums.js";

// Glucose values are whole mg/dL, accepted from 40 to 600. Anything outside
// that range is rejected as a likely typo.
export const MIN_READING_VALUE = 40;
export const MAX_READING_VALUE = 600;

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 100;
const MAX_LIST_OFFSET = 100_000;

const MIN_DATE = "1900-01-01";
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses a strict `YYYY-MM-DD` calendar date into a Date at 00:00:00 UTC.
 *
 * Readings are calendar dates (`@db.Date`), not instants, so no time zone is
 * ever applied: the string is interpreted as UTC midnight and serialized back
 * with `toISOString()`, which makes the round trip lossless. Impossible dates
 * such as 2026-02-30 are rejected instead of being rolled over to March.
 */
export function parseCalendarDate(value: string): Date | null {
  if (!DATE_PATTERN.test(value) || value < MIN_DATE) return null;

  const date = new Date(`${value}T00:00:00.000Z`);

  if (Number.isNaN(date.getTime())) return null;
  if (date.toISOString().slice(0, 10) !== value) return null;

  return date;
}

/** Formats a `@db.Date` value (UTC midnight) back to `YYYY-MM-DD`. */
export function formatCalendarDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const DATE_MESSAGE = "Date must be a valid calendar date in YYYY-MM-DD format.";

function dateField(requiredMessage: string) {
  return z
    .string({ error: requiredMessage })
    .transform((value, ctx) => {
      const date = parseCalendarDate(value);

      if (!date) {
        ctx.issues.push({ code: "custom", message: DATE_MESSAGE, input: value });
        return z.NEVER;
      }

      return date;
    });
}

const dateSchema = dateField("Date is required.");

const slotSchema = z.enum(ReadingSlot, {
  error: `Slot must be one of: ${Object.values(ReadingSlot).join(", ")}.`,
});

// Strict number: JSON strings such as "120" are rejected, never coerced.
const valueSchema = z
  .number({ error: "Value must be a number." })
  .int("Value must be a whole number.")
  .min(MIN_READING_VALUE, `Value must be at least ${MIN_READING_VALUE} mg/dL.`)
  .max(MAX_READING_VALUE, `Value must be at most ${MAX_READING_VALUE} mg/dL.`);

const OBJECT_MESSAGE = "Request body must be a JSON object.";

// strictObject rejects unknown keys, so a client can never smuggle in `userId`,
// `id`, or timestamps: ownership always comes from the verified token.
export const createReadingSchema = z.strictObject(
  { date: dateSchema, slot: slotSchema, value: valueSchema },
  { error: OBJECT_MESSAGE },
);

export const updateReadingSchema = z
  .strictObject(
    {
      date: dateSchema.optional(),
      slot: slotSchema.optional(),
      value: valueSchema.optional(),
    },
    { error: OBJECT_MESSAGE },
  )
  .refine((input) => Object.keys(input).length > 0, {
    message: "Provide at least one of: date, slot, value.",
  });

export const readingIdSchema = z.uuid({ error: "Invalid reading id." });

const queryInteger = (name: string, min: number, max: number) =>
  z
    .string({ error: `${name} must be a whole number.` })
    .regex(/^\d{1,9}$/, `${name} must be a whole number.`)
    .transform(Number)
    .pipe(
      z
        .number()
        .min(min, `${name} must be between ${min} and ${max}.`)
        .max(max, `${name} must be between ${min} and ${max}.`),
    );

export const listReadingsQuerySchema = z
  .strictObject(
    {
      from: dateField("From must be a valid date.").optional(),
      to: dateField("To must be a valid date.").optional(),
      slot: slotSchema.optional(),
      limit: queryInteger("Limit", 1, MAX_LIST_LIMIT).default(DEFAULT_LIST_LIMIT),
      offset: queryInteger("Offset", 0, MAX_LIST_OFFSET).default(0),
    },
    { error: "Invalid query parameters." },
  )
  .refine(
    ({ from, to }) => !from || !to || from.getTime() <= to.getTime(),
    { message: "From must not be after to." },
  );

export type CreateReadingInput = z.output<typeof createReadingSchema>;
export type UpdateReadingInput = z.output<typeof updateReadingSchema>;
export type ListReadingsQuery = z.output<typeof listReadingsQuerySchema>;
