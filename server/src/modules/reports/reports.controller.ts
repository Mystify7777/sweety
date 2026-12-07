import type { Request, RequestHandler, Response } from "express";

import {
  DEFAULT_TIME_ZONE,
  TIME_ZONE_HEADER,
  TIME_ZONE_MESSAGE,
  isValidTimeZone,
} from "../readings/readings.timezone.js";
import { getReports } from "./reports.service.js";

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

export const getReportsHandler = route(async (req, res) => {
  const userId = currentUserId(req);

  // The endpoint takes no parameters. Like the readings list, it refuses
  // unknown query parameters instead of silently ignoring them.
  if (Object.keys(req.query).length > 0) {
    throw new ReportError(400, "Invalid query parameters.");
  }

  const data = await getReports(userId, requestTimeZone(req));

  res.status(200).json({
    success: true,
    message: "Reports retrieved successfully.",
    data,
  });
});
