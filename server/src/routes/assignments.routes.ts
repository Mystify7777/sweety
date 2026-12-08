import { Router } from "express";

import {
  acceptAssignmentHandler,
  cancelAssignmentHandler,
  createInvitationHandler,
  createPatientRequestHandler,
  endAssignmentHandler,
  listAssignmentsHandler,
  redeemInvitationHandler,
  rejectAssignmentHandler,
  revokeInvitationHandler,
  searchDoctorsHandler,
} from "../modules/assignments/assignments.controller.js";
import {
  limitInvitationCreation,
  limitInvitationRedemption,
} from "../modules/assignments/invitation-rate-limit.middleware.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/role.middleware.js";

export const doctorDirectoryRouter = Router();
doctorDirectoryRouter.use(requireAuth, requireRole("PATIENT"));
doctorDirectoryRouter.get("/", searchDoctorsHandler);

export const patientInvitationsRouter = Router();
patientInvitationsRouter.use(requireAuth, requireRole("PATIENT"));
patientInvitationsRouter.post("/", limitInvitationCreation, createInvitationHandler);
patientInvitationsRouter.post("/:invitationId/revoke", revokeInvitationHandler);

const router = Router();
router.use(requireAuth);
router.post("/from-invitation", requireRole("DOCTOR"), limitInvitationRedemption, redeemInvitationHandler);
router.use(requireRole("PATIENT", "DOCTOR"));
router.get("/", listAssignmentsHandler);
router.post("/", requireRole("PATIENT"), createPatientRequestHandler);
router.post("/:assignmentId/accept", acceptAssignmentHandler);
router.post("/:assignmentId/reject", rejectAssignmentHandler);
router.post("/:assignmentId/cancel", cancelAssignmentHandler);
router.post("/:assignmentId/end", endAssignmentHandler);

export default router;
