import { Router } from "express";

import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth.middleware.js";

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
      createdAt: true,
    },
  });

  if (!user) {
    res.status(404).json({ success: false, message: "User not found." });
    return;
  }

  res.set("Cache-Control", "no-store").status(200).json({
    success: true,
    message: "Authenticated user retrieved successfully.",
    data: { user },
  });
});

export default router;
