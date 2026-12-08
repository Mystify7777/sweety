import { Router } from "express";
import { z } from "zod";

import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth.middleware.js";

const router = Router();
router.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

router.get("/", async (req, res) => {
  const recipientId = req.auth!.userId;
  const notifications = await prisma.notification.findMany({
    where: { recipientId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, type: true, referenceId: true, readAt: true, createdAt: true },
  });
  res.status(200).json({ success: true, message: "Notifications retrieved.", data: { notifications } });
});

router.patch("/:notificationId/read", async (req, res) => {
  const parsed = z.uuid().safeParse(req.params.notificationId);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid notification id." });
    return;
  }
  const result = await prisma.notification.updateMany({
    where: { id: parsed.data, recipientId: req.auth!.userId, readAt: null },
    data: { readAt: new Date() },
  });
  if (result.count === 0) {
    const owned = await prisma.notification.findFirst({
      where: { id: parsed.data, recipientId: req.auth!.userId },
      select: { id: true },
    });
    if (!owned) {
      res.status(404).json({ success: false, message: "Notification not found." });
      return;
    }
  }
  res.status(200).json({ success: true, message: "Notification marked as read.", data: null });
});

export default router;
