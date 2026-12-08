import type { Request, RequestHandler } from "express";
import type { ZodType } from "zod";
import { z } from "zod";

import { GovernanceError } from "../governance/governance.service.js";
import { parseCalendarDate } from "../readings/readings.schemas.js";
import { listReadingsQuerySchema } from "../readings/readings.schemas.js";
import {
  DEFAULT_TIME_ZONE,
  TIME_ZONE_HEADER,
  TIME_ZONE_MESSAGE,
  isValidTimeZone,
  todayInTimeZone,
} from "../readings/readings.timezone.js";
import { getAssignedPatientReadings, getAssignedPatientReports } from "./doctor-data.service.js";

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new GovernanceError(400, result.error.issues[0]?.message ?? "Invalid request.");
  return result.data;
}

function patientId(req: Request): string {
  const result = parse(z.uuid(), req.params.patientId);
  return result;
}

function doctorId(req: Request): string {
  const id = req.auth?.userId;
  if (!id) throw new GovernanceError(401, "Authentication required.");
  return id;
}

function timeZone(req: Request): string {
  const value = req.get(TIME_ZONE_HEADER);
  if (value === undefined) return DEFAULT_TIME_ZONE;
  const zone = value.trim();
  if (!isValidTimeZone(zone)) throw new GovernanceError(400, TIME_ZONE_MESSAGE);
  return zone;
}

function route(handler: (req: Request) => Promise<{ message: string; data: unknown }>): RequestHandler {
  return async (req, res, next) => {
    try {
      const result = await handler(req);
      res.set("Cache-Control", "no-store").status(200).json({ success: true, ...result });
    } catch (error) {
      if (error instanceof GovernanceError) {
        res.set("Cache-Control", "no-store").status(error.status).json({ success: false, message: error.message });
        return;
      }
      next(error);
    }
  };
}

export const assignedPatientReadingsHandler = route(async (req) => {
  const query = parse(listReadingsQuerySchema, req.query);
  const data = await getAssignedPatientReadings(doctorId(req), patientId(req), query);
  return { message: "Assigned patient readings retrieved.", data };
});

export const assignedPatientReportsHandler = route(async (req) => {
  if (Object.keys(req.query).some((key) => key !== "date")) throw new GovernanceError(400, "Invalid query parameters.");
  const selectedDate = req.query.date;
  if (selectedDate !== undefined && (typeof selectedDate !== "string" || parseCalendarDate(selectedDate) === null)) {
    throw new GovernanceError(400, "Date must be a valid calendar date in YYYY-MM-DD format.");
  }
  const zone = timeZone(req);
  if (typeof selectedDate === "string" && selectedDate > todayInTimeZone(zone)) {
    throw new GovernanceError(400, "Date must not be in the future.");
  }
  const data = await getAssignedPatientReports(doctorId(req), patientId(req), zone, selectedDate as string | undefined);
  return { message: "Assigned patient reports retrieved.", data };
});
