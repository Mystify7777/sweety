import type { Request, RequestHandler } from "express";

import { prisma } from "../../lib/prisma.js";
import { GovernanceError } from "../governance/governance.service.js";
import { parseCalendarDate } from "../readings/readings.schemas.js";
import { updatePatientProfileSchema } from "./profile.schemas.js";

export const updatePatientProfileHandler: RequestHandler = async (req: Request, res, next) => {
  try {
    const userId = req.auth?.userId;
    if (!userId) throw new GovernanceError(401, "Authentication required.");
    const parsed = updatePatientProfileSchema.safeParse(req.body);
    if (!parsed.success) throw new GovernanceError(400, parsed.error.issues[0]?.message ?? "Invalid profile.");
    const input = parsed.data;
    const current = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, gender: true } });
    if (!current || current.role !== "PATIENT") throw new GovernanceError(403, "Patient profile cannot be updated by this account.");
    const gender = input.gender === undefined ? current.gender : input.gender;
    const description = input.genderDescription;
    if (description !== undefined && description !== null && gender !== "SELF_DESCRIBE") {
      throw new GovernanceError(400, "A gender description is only allowed with self-describe.");
    }
    if (input.dateOfBirth && parseCalendarDate(input.dateOfBirth)!.getTime() > Date.now()) {
      throw new GovernanceError(400, "Date of birth cannot be in the future.");
    }
    const user = await prisma.user.update({
      where: { id: userId },
      data: {
        ...(input.gender === undefined ? {} : { gender: input.gender }),
        ...(input.genderDescription !== undefined
          ? { genderDescription: input.genderDescription }
          : input.gender !== undefined && gender !== "SELF_DESCRIBE"
            ? { genderDescription: null }
            : {}),
        ...(input.dateOfBirth === undefined ? {} : { dateOfBirth: input.dateOfBirth ? parseCalendarDate(input.dateOfBirth) : null }),
      },
      select: { id: true, role: true, gender: true, genderDescription: true, dateOfBirth: true },
    });
    res.set("Cache-Control", "no-store").status(200).json({
      success: true,
      message: "Profile updated.",
      data: { profile: { ...user, dateOfBirth: user.dateOfBirth?.toISOString().slice(0, 10) ?? null } },
    });
  } catch (error) {
    if (error instanceof GovernanceError) {
      res.set("Cache-Control", "no-store").status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
};
