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
  // Optional: omitting the query browses all approved doctors.
  query: z
    .string()
    .trim()
    .max(100)
    .refine((value) => value.length === 0 || value.length >= 2, "Search text must be at least 2 characters.")
    .optional(),
});
