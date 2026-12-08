import { Router } from "express";

import {
  assignedPatientReadingsHandler,
  assignedPatientReportsHandler,
} from "../modules/doctor-data/doctor-data.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/role.middleware.js";

const router = Router();
router.use(requireAuth, requireRole("DOCTOR"));
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.get("/patients/:patientId/readings", assignedPatientReadingsHandler);
router.get("/patients/:patientId/reports", assignedPatientReportsHandler);

export default router;
