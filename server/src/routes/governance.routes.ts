import { Router } from "express";

import {
  approveApplicationHandler,
  listAuditEventsHandler,
  listGovernanceAssignmentsHandler,
  listGovernanceDoctorsHandler,
  myApplicationHandler,
  listApplicationsHandler,
  reinstateDoctorHandler,
  rejectApplicationHandler,
  submitApplicationHandler,
  suspendDoctorHandler,
} from "../modules/governance/governance.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/role.middleware.js";
import { revokeAssignmentHandler } from "../modules/assignments/assignments.controller.js";

export const doctorApplicationsRouter = Router();
doctorApplicationsRouter.use(requireAuth, requireRole("PATIENT"));
doctorApplicationsRouter.get("/", myApplicationHandler);
doctorApplicationsRouter.post("/", submitApplicationHandler);

const adminRouter = Router();
adminRouter.use(requireAuth, requireRole("ADMIN"));
adminRouter.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
adminRouter.get("/doctor-applications", listApplicationsHandler);
adminRouter.get("/doctors", listGovernanceDoctorsHandler);
adminRouter.get("/assignments", listGovernanceAssignmentsHandler);
adminRouter.get("/audit-events", listAuditEventsHandler);
adminRouter.post("/doctor-applications/:applicationId/approve", approveApplicationHandler);
adminRouter.post("/doctor-applications/:applicationId/reject", rejectApplicationHandler);
adminRouter.post("/doctors/:doctorId/suspend", suspendDoctorHandler);
adminRouter.post("/doctors/:doctorId/reinstate", reinstateDoctorHandler);
adminRouter.post("/assignments/:assignmentId/revoke", revokeAssignmentHandler);

export default adminRouter;
