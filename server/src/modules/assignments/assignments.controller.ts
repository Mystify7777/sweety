import type { Request, RequestHandler } from "express";
import type { ZodType } from "zod";

import { GovernanceError } from "../governance/governance.service.js";
import {
  cancelAssignment,
  createPatientInitiatedRequest,
  createPatientInvitation,
  endAssignment,
  listAssignments,
  redeemPatientInvitation,
  revokeAssignment,
  revokePatientInvitation,
  respondToAssignment,
  searchActiveDoctors,
} from "./assignments.service.js";
import {
  assignmentIdSchema,
  createPatientRequestSchema,
  doctorSearchSchema,
  endAssignmentSchema,
  redeemInvitationSchema,
} from "./assignment.schemas.js";

function actorId(req: Request): string {
  const id = req.auth?.userId;
  if (!id) throw new GovernanceError(401, "Authentication required.");
  return id;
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

export const createInvitationHandler = route(async (req) => ({
  status: 201,
  message: "Invitation code created. Share it with your doctor; it can only be used once.",
  data: { invitation: await createPatientInvitation(actorId(req)) },
}));

export const revokeInvitationHandler = route(async (req) => {
  const id = parse(assignmentIdSchema, req.params.invitationId);
  await revokePatientInvitation(actorId(req), id);
  return { message: "Invitation revoked." };
});

export const redeemInvitationHandler = route(async (req) => {
  const { code } = parse(redeemInvitationSchema, req.body);
  const assignment = await redeemPatientInvitation(actorId(req), code);
  return { status: 201, message: "Assignment request sent to the patient.", data: { assignment } };
});

export const createPatientRequestHandler = route(async (req) => {
  const { doctorId } = parse(createPatientRequestSchema, req.body);
  const assignment = await createPatientInitiatedRequest(actorId(req), doctorId);
  return { status: 201, message: "Assignment request sent to the doctor.", data: { assignment } };
});

export const searchDoctorsHandler = route(async (req) => {
  const { query } = parse(doctorSearchSchema, req.query);
  const doctors = await searchActiveDoctors(query ?? "");
  return { message: "Approved doctors retrieved.", data: { doctors } };
});

export const listAssignmentsHandler = route(async (req) => ({
  message: "Assignments retrieved.",
  data: { assignments: await listAssignments(actorId(req)) },
}));

export const acceptAssignmentHandler = route(async (req) => {
  await respondToAssignment(actorId(req), parse(assignmentIdSchema, req.params.assignmentId), "accept");
  return { message: "Assignment accepted." };
});

export const rejectAssignmentHandler = route(async (req) => {
  await respondToAssignment(actorId(req), parse(assignmentIdSchema, req.params.assignmentId), "reject");
  return { message: "Assignment rejected." };
});

export const cancelAssignmentHandler = route(async (req) => {
  await cancelAssignment(actorId(req), parse(assignmentIdSchema, req.params.assignmentId));
  return { message: "Assignment request cancelled." };
});

export const endAssignmentHandler = route(async (req) => {
  const { reason } = parse(endAssignmentSchema, req.body ?? {});
  await endAssignment(actorId(req), parse(assignmentIdSchema, req.params.assignmentId), reason);
  return { message: "Assignment ended." };
});

export const revokeAssignmentHandler = route(async (req) => {
  await revokeAssignment(actorId(req), parse(assignmentIdSchema, req.params.assignmentId));
  return { message: "Assignment revoked." };
});
