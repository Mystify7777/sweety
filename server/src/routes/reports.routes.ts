import { Router } from "express";

import { getReportsHandler } from "../modules/reports/reports.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";

const router = Router();

// Reports summarise personal health data: they require a verified token and
// must not be stored by browsers or shared caches.
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.use(requireAuth);

router.get("/", getReportsHandler);

export default router;
