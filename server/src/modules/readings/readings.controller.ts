import type { Request, RequestHandler, Response } from "express";
import type { ZodType } from "zod";

import {
  DEFAULT_TIME_ZONE,
  TIME_ZONE_HEADER,
  TIME_ZONE_MESSAGE,
  isValidTimeZone,
  todayInTimeZone,
} from "./readings.timezone.js";
import {
  createReadingSchema,
  formatCalendarDate,
  listReadingsQuerySchema,
  readingIdSchema,
  updateReadingSchema,
} from "./readings.schemas.js";
import {
  ReadingError,
  createReading,
  deleteReading,
  getReading,
  listReadings,
  updateReading,
} from "./readings.service.js";

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new ReadingError(
      400,
      result.error.issues[0]?.message ?? "Invalid request.",
    );
  }

  return result.data;
}

// Identity comes only from the verified token that `requireAuth` stored.
// Nothing from the body, query, or URL is ever used as a user id.
function currentUserId(req: Request): string {
  const userId = req.auth?.userId;

  if (!userId) throw new ReadingError(401, "Authentication required.");

  return userId;
}

// The client's time zone decides what "today" means for the future-date rule.
// It is optional (see DEFAULT_TIME_ZONE) but rejected when present and invalid.
function requestTimeZone(req: Request): string {
  const header = req.get(TIME_ZONE_HEADER);

  if (header === undefined) return DEFAULT_TIME_ZONE;

  const timeZone = header.trim();

  if (!isValidTimeZone(timeZone)) throw new ReadingError(400, TIME_ZONE_MESSAGE);

  return timeZone;
}

// `date` is UTC midnight of the submitted calendar date. Comparing the
// `YYYY-MM-DD` strings keeps the check free of any Date/time zone arithmetic.
function assertNotFuture(date: Date, timeZone: string): void {
  if (formatCalendarDate(date) > todayInTimeZone(timeZone)) {
    throw new ReadingError(400, "Date must not be in the future.");
  }
}

// Known ReadingErrors are answered here; anything else goes to the central
// error handler, which hides internal details behind a generic 500.
function route(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof ReadingError) {
        res
          .status(error.status)
          .json({ success: false, message: error.message });
        return;
      }
      next(error);
    }
  };
}

export const createReadingHandler = route(async (req, res) => {
  const userId = currentUserId(req);
  const input = parse(createReadingSchema, req.body);
  assertNotFuture(input.date, requestTimeZone(req));
  const reading = await createReading(userId, input);

  res.status(201).json({
    success: true,
    message: "Reading created successfully.",
    data: { reading },
  });
});

export const listReadingsHandler = route(async (req, res) => {
  const userId = currentUserId(req);
  const query = parse(listReadingsQuerySchema, req.query);
  const data = await listReadings(userId, query);

  res.status(200).json({
    success: true,
    message: "Readings retrieved successfully.",
    data,
  });
});

export const getReadingHandler = route(async (req, res) => {
  const userId = currentUserId(req);
  const id = parse(readingIdSchema, req.params.id);
  const reading = await getReading(userId, id);

  res.status(200).json({
    success: true,
    message: "Reading retrieved successfully.",
    data: { reading },
  });
});

export const updateReadingHandler = route(async (req, res) => {
  const userId = currentUserId(req);
  const id = parse(readingIdSchema, req.params.id);
  const input = parse(updateReadingSchema, req.body);
  // The time zone only matters when the date changes, so it is read (and
  // validated) only then. A value- or slot-only update ignores the header.
  if (input.date) {
    assertNotFuture(input.date, requestTimeZone(req));
  }
  const reading = await updateReading(userId, id, input);

  res.status(200).json({
    success: true,
    message: "Reading updated successfully.",
    data: { reading },
  });
});

export const deleteReadingHandler = route(async (req, res) => {
  const userId = currentUserId(req);
  const id = parse(readingIdSchema, req.params.id);
  const deleted = await deleteReading(userId, id);

  res.status(200).json({
    success: true,
    message: "Reading deleted successfully.",
    data: deleted,
  });
});
