import { Router } from "express";

import {
  createReadingHandler,
  deleteReadingHandler,
  getReadingHandler,
  listReadingsHandler,
  updateReadingHandler,
} from "../modules/readings/readings.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/role.middleware.js";

const router = Router();

// Every readings route requires a verified token. Responses hold personal
// health data, so they must not be stored by browsers or shared caches.
router.use(requireAuth);
router.use(requireRole("PATIENT"));
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

router.post("/", createReadingHandler);
router.get("/", listReadingsHandler);
router.get("/:id", getReadingHandler);
router.patch("/:id", updateReadingHandler);
router.delete("/:id", deleteReadingHandler);

export default router;
