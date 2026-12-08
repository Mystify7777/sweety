import { Router } from "express";

import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/role.middleware.js";
import { updatePatientProfileHandler } from "../modules/auth/profile.controller.js";

const router = Router();

// Returns the public profile of the authenticated user.
router.get("/me", requireAuth, async (req, res) => {
  const userId = req.auth?.userId;

  if (!userId) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required." });
    return;
  }

  // `select` keeps passwordHash from ever being loaded into memory.
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      createdAt: true,
    },
  });

  if (!user) {
    res.status(404).json({ success: false, message: "User not found." });
    return;
  }

  let publicUser: Record<string, unknown> = user;
  if (user.role === "PATIENT") {
    const patientProfile = await prisma.user.findUnique({
      where: { id: userId },
      select: { gender: true, genderDescription: true, dateOfBirth: true },
    });
    publicUser = {
      ...user,
      gender: patientProfile?.gender ?? null,
      genderDescription: patientProfile?.genderDescription ?? null,
      dateOfBirth: patientProfile?.dateOfBirth?.toISOString().slice(0, 10) ?? null,
    };
  }

  res.set("Cache-Control", "no-store").status(200).json({
    success: true,
    message: "Authenticated user retrieved successfully.",
    data: { user: publicUser },
  });
});

router.patch("/profile", requireAuth, requireRole("PATIENT"), updatePatientProfileHandler);

export default router;
