import type { Request, RequestHandler } from "express";
import type { ZodType } from "zod";

import {
  decideDoctorApplication,
  GovernanceError,
  getMyDoctorApplication,
  listDoctorApplications,
  listAuditEvents,
  listGovernanceAssignments,
  listGovernanceDoctors,
  setDoctorSuspended,
  submitDoctorApplication,
} from "./governance.service.js";
import { doctorApplicationSchema, uuidParamSchema } from "./governance.schemas.js";

function currentUserId(req: Request): string {
  const userId = req.auth?.userId;
  if (!userId) throw new GovernanceError(401, "Authentication required.");
  return userId;
}

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new GovernanceError(400, result.error.issues[0]?.message ?? "Invalid request.");
  return result.data;
}

function route(handler: (req: Request) => Promise<{ status?: number; message: string; data?: unknown }>): RequestHandler {
  return async (req, res, next) => {
    try {
      const result = await handler(req);
      res.set("Cache-Control", "no-store").status(result.status ?? 200).json({
        success: true,
        message: result.message,
        ...(result.data === undefined ? {} : { data: result.data }),
      });
    } catch (error) {
      if (error instanceof GovernanceError) {
        res.set("Cache-Control", "no-store").status(error.status).json({ success: false, message: error.message });
        return;
      }
      next(error);
    }
  };
}

export const submitApplicationHandler = route(async (req) => {
  const input = parse(doctorApplicationSchema, req.body);
  const application = await submitDoctorApplication(currentUserId(req), input);
  return { status: 201, message: "Doctor application submitted for review.", data: { application } };
});

export const myApplicationHandler = route(async (req) => ({
  message: "Doctor application retrieved.",
  data: { application: await getMyDoctorApplication(currentUserId(req)) },
}));

export const listApplicationsHandler = route(async (req) => {
  const statusValue = req.query.status;
  if (statusValue !== undefined && (typeof statusValue !== "string" || !["PENDING_APPROVAL", "APPROVED", "REJECTED"].includes(statusValue))) {
    throw new GovernanceError(400, "Invalid application status.");
  }
  const applications = await listDoctorApplications(statusValue as "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | undefined);
  return { message: "Doctor applications retrieved.", data: { applications } };
});

export const listGovernanceDoctorsHandler = route(async () => ({
  message: "Doctors retrieved.",
  data: { doctors: await listGovernanceDoctors() },
}));

export const listGovernanceAssignmentsHandler = route(async () => ({
  message: "Assignment history retrieved.",
  data: { assignments: await listGovernanceAssignments() },
}));

export const listAuditEventsHandler = route(async () => ({
  message: "Audit events retrieved.",
  data: { events: await listAuditEvents() },
}));

export const approveApplicationHandler = route(async (req) => {
  const applicationId = parse(uuidParamSchema, req.params.applicationId);
  await decideDoctorApplication(currentUserId(req), applicationId, "approve");
  return { message: "Doctor application approved." };
});

export const rejectApplicationHandler = route(async (req) => {
  const applicationId = parse(uuidParamSchema, req.params.applicationId);
  await decideDoctorApplication(currentUserId(req), applicationId, "reject");
  return { message: "Doctor application rejected." };
});

export const suspendDoctorHandler = route(async (req) => {
  const doctorId = parse(uuidParamSchema, req.params.doctorId);
  await setDoctorSuspended(currentUserId(req), doctorId, true);
  return { message: "Doctor suspended." };
});

export const reinstateDoctorHandler = route(async (req) => {
  const doctorId = parse(uuidParamSchema, req.params.doctorId);
  await setDoctorSuspended(currentUserId(req), doctorId, false);
  return { message: "Doctor reinstated." };
});
