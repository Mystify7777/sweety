import type { Request, RequestHandler, Response } from "express";

import { parseCalendarDate } from "../readings/readings.schemas.js";
import {
  DEFAULT_TIME_ZONE,
  TIME_ZONE_HEADER,
  TIME_ZONE_MESSAGE,
  isValidTimeZone,
  todayInTimeZone,
} from "../readings/readings.timezone.js";
import { getReports, getReportsForDate } from "./reports.service.js";

// Expected, client-safe failure. Anything else goes to the central error
// handler, which hides internal details behind a generic 500.
class ReportError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ReportError";
  }
}

// Identity comes only from the verified token that `requireAuth` stored.
// Nothing from the query, headers, or URL is ever used as a user id.
function currentUserId(req: Request): string {
  const userId = req.auth?.userId;

  if (!userId) throw new ReportError(401, "Authentication required.");

  return userId;
}

// Same rule as the readings API: the zone is optional (Asia/Kolkata when the
// header is absent) but rejected when present and not a valid IANA zone.
function requestTimeZone(req: Request): string {
  const header = req.get(TIME_ZONE_HEADER);

  if (header === undefined) return DEFAULT_TIME_ZONE;

  const timeZone = header.trim();

  if (!isValidTimeZone(timeZone)) throw new ReportError(400, TIME_ZONE_MESSAGE);

  return timeZone;
}

function route(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof ReportError) {
        res
          .status(error.status)
          .json({ success: false, message: error.message });
        return;
      }
      next(error);
    }
  };
}

const DATE_MESSAGE = "Date must be a valid calendar date in YYYY-MM-DD format.";
const FUTURE_MESSAGE = "Date must not be in the future.";

// `date` is the only query parameter. Like the readings list, the endpoint
// refuses anything else instead of silently ignoring it.
function selectedDateParam(req: Request): string | undefined {
  const query = req.query;

  if (Object.keys(query).some((key) => key !== "date")) {
    throw new ReportError(400, "Invalid query parameters.");
  }

  if (!Object.hasOwn(query, "date")) return undefined;

  // Exactly one strict `YYYY-MM-DD` value that is a real calendar day on or
  // after 1900-01-01: the same rule as a reading's date. Repeated parameters
  // arrive as an array and an empty value as "", so both are refused here.
  const value = query.date;

  if (typeof value !== "string" || parseCalendarDate(value) === null) {
    throw new ReportError(400, DATE_MESSAGE);
  }

  return value;
}

export const getReportsHandler = route(async (req, res) => {
  const userId = currentUserId(req);
  const date = selectedDateParam(req);
  const timeZone = requestTimeZone(req);

  // One instant decides "today", for the future-date check and for the
  // default report alike.
  const now = new Date();

  if (date === undefined) {
    const data = await getReports(userId, timeZone, now);

    res.status(200).json({
      success: true,
      message: "Reports retrieved successfully.",
      data,
    });
    return;
  }

  // A selected date is judged in the client's zone, exactly like a reading's
  // date. The strings compare as calendar days, so no Date arithmetic is
  // involved.
  if (date > todayInTimeZone(timeZone, now)) {
    throw new ReportError(400, FUTURE_MESSAGE);
  }

  const data = await getReportsForDate(userId, timeZone, date);

  res.status(200).json({
    success: true,
    message: "Reports retrieved successfully.",
    data,
  });
});
