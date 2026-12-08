import { z } from "zod";

export const createPatientRequestSchema = z.object({ doctorId: z.uuid() });
export const redeemInvitationSchema = z.object({
  code: z.string().min(32).max(100),
});
export const assignmentIdSchema = z.uuid();
export const endAssignmentSchema = z.object({
  reason: z.string().trim().max(1000).optional(),
});
export const doctorSearchSchema = z.object({
  query: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(2, "Search query must be at least 2 characters").max(100).optional().default(""),
  ),
});
