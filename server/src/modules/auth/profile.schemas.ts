import { z } from "zod";

import { parseCalendarDate } from "../readings/readings.schemas.js";

const genderSchema = z.enum(["FEMALE", "MALE", "SELF_DESCRIBE", "PREFER_NOT_TO_SAY"]);

export const updatePatientProfileSchema = z.strictObject({
  gender: genderSchema.nullable().optional(),
  genderDescription: z.string().trim().max(120).nullable().optional(),
  dateOfBirth: z.string().refine((value) => parseCalendarDate(value) !== null, "Enter a valid date of birth.").nullable().optional(),
}).refine((value) => Object.keys(value).length > 0, "Provide at least one profile field.");

export type UpdatePatientProfileInput = z.infer<typeof updatePatientProfileSchema>;
