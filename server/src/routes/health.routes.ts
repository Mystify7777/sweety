
import { Router } from "express";
import { prisma } from "../lib/prisma.js";

const router = Router();

// Confirms that the API process is running.
router.get("/", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Sweety API is running.",
  });
});

// Confirms that the database is reachable.
router.get("/ready", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;

    res.status(200).json({
      success: true,
      message: "Sweety API is ready.",
      checks: {
        database: "connected",
      },
    });
  } catch {
    res.status(503).json({
      success: false,
      message: "Service temporarily unavailable.",
      checks: {
        database: "disconnected",
      },
    });
  }
});

export default router;
