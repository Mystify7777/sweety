import { z } from "zod";

const requiredText = (label: string, max: number) =>
  z.string().trim().min(1, `${label} is required.`).max(max, `${label} must be at most ${max} characters.`);

export const doctorApplicationSchema = z.object({
  professionalName: requiredText("Professional name", 120),
  registrationNumber: requiredText("Registration number", 120),
  issuingCouncil: requiredText("Issuing council", 160),
  qualification: requiredText("Qualification", 200),
  supportingDetails: z.string().trim().max(5000, "Supporting details must be at most 5000 characters.").optional(),
});

export const uuidParamSchema = z.uuid();

export type DoctorApplicationInput = z.infer<typeof doctorApplicationSchema>;
