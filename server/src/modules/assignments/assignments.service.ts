import { createHash, randomBytes } from "node:crypto";

import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { GovernanceError } from "../governance/governance.service.js";

const PENDING_DAYS = 30;
const INVITATION_HOURS = configuredInteger("PATIENT_INVITATION_EXPIRY_HOURS", 24, 1, 168);
const RETRY_DAYS = configuredInteger("ASSIGNMENT_RETRY_COOLDOWN_DAYS", 7, 1, 365);

function configuredInteger(key: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[key] ?? fallback);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function cooldownStart(now: Date): Date {
  return new Date(now.getTime() - RETRY_DAYS * 24 * 60 * 60 * 1000);
}

function invitationExpiry(now: Date): Date {
  return new Date(now.getTime() + INVITATION_HOURS * 60 * 60 * 1000);
}

function invitationHash(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`);
}

async function lockPair(tx: Prisma.TransactionClient, doctorId: string, patientId: string): Promise<void> {
  // All assignment transitions and suspension use this lock order.
  await lockUser(tx, doctorId);
  await lockUser(tx, patientId);
}

async function serializable<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (retryable && attempt < 2) continue;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new GovernanceError(409, "The assignment changed concurrently. Refresh and try again.");
      }
      throw error;
    }
  }
}

async function assertPatient(tx: Prisma.TransactionClient, patientId: string): Promise<void> {
  const patient = await tx.user.findUnique({ where: { id: patientId }, select: { role: true } });
  if (!patient || patient.role !== "PATIENT") throw new GovernanceError(409, "Patient account is not eligible.");
}

async function assertActiveDoctor(tx: Prisma.TransactionClient, doctorId: string): Promise<void> {
  const doctor = await tx.user.findUnique({
    where: { id: doctorId },
    select: { role: true, doctorProfile: { select: { status: true } } },
  });
  if (!doctor || doctor.role !== "DOCTOR" || doctor.doctorProfile?.status !== "ACTIVE") {
    throw new GovernanceError(403, "Doctor account is not active.");
  }
}

async function checkRetryCooldown(
  tx: Prisma.TransactionClient,
  doctorId: string,
  patientId: string,
  now: Date,
): Promise<void> {
  const rejected = await tx.doctorPatientAssignment.findFirst({
    where: { doctorId, patientId, status: "REJECTED", respondedAt: { gte: cooldownStart(now) } },
    select: { id: true },
  });
  if (rejected) throw new GovernanceError(409, `A new request for this relationship may be sent after ${RETRY_DAYS} days.`);
}

async function writeRequest(tx: Prisma.TransactionClient, input: {
  doctorId: string;
  patientId: string;
  initiatorId: string;
  invitationId?: string;
  now: Date;
}) {
  await assertActiveDoctor(tx, input.doctorId);
  await assertPatient(tx, input.patientId);
  if (input.doctorId === input.patientId) throw new GovernanceError(400, "Doctor and patient must be different accounts.");
  const alreadyAssigned = await tx.doctorPatientAssignment.findFirst({
    where: { doctorId: input.doctorId, patientId: input.patientId, status: "ACTIVE" },
    select: { id: true },
  });
  if (alreadyAssigned) throw new GovernanceError(409, "This doctor is already assigned to the patient.");
  await checkRetryCooldown(tx, input.doctorId, input.patientId, input.now);

  const assignment = await tx.doctorPatientAssignment.create({
    data: {
      doctorId: input.doctorId,
      patientId: input.patientId,
      initiatedById: input.initiatorId,
      status: "PENDING",
      requestedAt: input.now,
    },
    select: { id: true },
  });
  if (input.invitationId) {
    const consumed = await tx.patientInvitation.updateMany({
      where: { id: input.invitationId, usedAt: null, revokedAt: null, expiresAt: { gt: input.now } },
      data: { usedAt: input.now },
    });
    if (consumed.count !== 1) throw new GovernanceError(410, "Invitation code is invalid or expired.");
    await tx.auditEvent.create({
      data: { actorId: input.initiatorId, action: "INVITATION_REDEEMED", targetType: "PatientInvitation", targetId: input.invitationId },
    });
  }
  await tx.auditEvent.create({
    data: { actorId: input.initiatorId, action: "ASSIGNMENT_REQUESTED", targetType: "DoctorPatientAssignment", targetId: assignment.id },
  });
  const recipientId = input.initiatorId === input.patientId ? input.doctorId : input.patientId;
  await tx.notification.create({
    data: { recipientId, type: "ASSIGNMENT_REQUEST_RECEIVED", referenceId: assignment.id },
  });
  return assignment;
}

export async function createPatientInvitation(patientId: string): Promise<{ id: string; code: string; expiresAt: Date }> {
  const code = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = invitationExpiry(now);
  return prisma.$transaction(async (tx) => {
    await assertPatient(tx, patientId);
    const invitation = await tx.patientInvitation.create({
      data: { patientId, codeHash: invitationHash(code), expiresAt },
      select: { id: true, expiresAt: true },
    });
    await tx.auditEvent.create({
      data: { actorId: patientId, action: "INVITATION_CREATED", targetType: "PatientInvitation", targetId: invitation.id },
    });
    return { ...invitation, code };
  });
}

export async function revokePatientInvitation(patientId: string, invitationId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const changed = await tx.patientInvitation.updateMany({
      where: { id: invitationId, patientId, revokedAt: null, usedAt: null },
      data: { revokedAt: new Date() },
    });
    if (changed.count !== 1) throw new GovernanceError(404, "Invitation not found or no longer active.");
    await tx.auditEvent.create({
      data: { actorId: patientId, action: "INVITATION_REVOKED", targetType: "PatientInvitation", targetId: invitationId },
    });
  });
}

export async function createPatientInitiatedRequest(patientId: string, doctorId: string) {
  const now = new Date();
  try {
    return await prisma.$transaction(async (tx) => {
      await lockPair(tx, doctorId, patientId);
      await assertPatient(tx, patientId);
      return writeRequest(tx, { doctorId, patientId, initiatorId: patientId, now });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new GovernanceError(409, "A request for this doctor and patient is already pending.");
    }
    throw error;
  }
}

export async function redeemPatientInvitation(doctorId: string, code: string) {
  const now = new Date();
  const codeHash = invitationHash(code);
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, doctorId);
    await assertActiveDoctor(tx, doctorId);
    const lookup = await tx.patientInvitation.findUnique({ where: { codeHash }, select: { id: true, patientId: true } });
    if (!lookup) throw new GovernanceError(404, "Invitation code is invalid or expired.");
    await lockUser(tx, lookup.patientId);
    const invitation = await tx.patientInvitation.findUnique({ where: { id: lookup.id } });
    if (!invitation || invitation.usedAt || invitation.revokedAt || invitation.expiresAt <= now) {
      throw new GovernanceError(404, "Invitation code is invalid or expired.");
    }
    return writeRequest(tx, {
      doctorId,
      patientId: invitation.patientId,
      initiatorId: doctorId,
      invitationId: invitation.id,
      now,
    });
  }).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new GovernanceError(409, "A request for this doctor and patient is already pending.");
    }
    throw error;
  });
}

function pendingExpired(requestedAt: Date, now: Date): boolean {
  return now.getTime() - requestedAt.getTime() >= PENDING_DAYS * 24 * 60 * 60 * 1000;
}

async function expirePending(tx: Prisma.TransactionClient, assignment: {
  id: string; doctorId: string; patientId: string; requestedAt: Date; status: string;
}, now: Date): Promise<boolean> {
  if (assignment.status !== "PENDING" || !pendingExpired(assignment.requestedAt, now)) return false;
  await tx.doctorPatientAssignment.update({ where: { id: assignment.id }, data: { status: "EXPIRED", respondedAt: now, endedAt: now } });
  await tx.auditEvent.create({
    data: { action: "ASSIGNMENT_EXPIRED", targetType: "DoctorPatientAssignment", targetId: assignment.id },
  });
  await tx.notification.createMany({
    data: [assignment.doctorId, assignment.patientId].map((recipientId) => ({
      recipientId, type: "ASSIGNMENT_EXPIRED" as const, referenceId: assignment.id,
    })),
  });
  return true;
}

export async function respondToAssignment(actorId: string, assignmentId: string, decision: "accept" | "reject"): Promise<void> {
  const result = await serializable(async (tx) => {
    const initial = await tx.doctorPatientAssignment.findUnique({ where: { id: assignmentId }, select: { doctorId: true, patientId: true } });
    if (!initial) throw new GovernanceError(404, "Assignment request not found.");
    await lockPair(tx, initial.doctorId, initial.patientId);
    const assignment = await tx.doctorPatientAssignment.findUnique({
      where: { id: assignmentId },
      select: { id: true, doctorId: true, patientId: true, initiatedById: true, status: true, requestedAt: true },
    });
    if (!assignment) throw new GovernanceError(404, "Assignment request not found.");
    if (assignment.status !== "PENDING") throw new GovernanceError(409, "This request is no longer pending.");
    const isDoctorInitiated = assignment.initiatedById === assignment.doctorId;
    const expectedResponder = isDoctorInitiated ? assignment.patientId : assignment.doctorId;
    if (actorId !== expectedResponder) throw new GovernanceError(403, "Only the other party can respond to this request.");
    const now = new Date();
    if (pendingExpired(assignment.requestedAt, now)) {
      await expirePending(tx, assignment, now);
      return { expired: true };
    }
    await assertActiveDoctor(tx, assignment.doctorId);
    await assertPatient(tx, assignment.patientId);
    if (decision === "reject") {
      await tx.doctorPatientAssignment.update({
        where: { id: assignmentId },
        data: { status: "REJECTED", respondedAt: now },
      });
      await tx.auditEvent.create({
        data: { actorId, action: "ASSIGNMENT_REJECTED", targetType: "DoctorPatientAssignment", targetId: assignmentId },
      });
      await tx.notification.create({
        data: { recipientId: assignment.initiatedById, type: "ASSIGNMENT_REJECTED", referenceId: assignmentId },
      });
      return { expired: false };
    }

    // Only accepted requests switch access. End the previous doctor first,
    // then activate this request inside the same transaction.
    const previous = await tx.doctorPatientAssignment.findFirst({
      where: { patientId: assignment.patientId, status: "ACTIVE" },
      select: { id: true, doctorId: true },
    });
    if (previous) {
      await tx.doctorPatientAssignment.update({
        where: { id: previous.id },
        data: { status: "ENDED", endedAt: now, endedById: assignment.patientId },
      });
      await tx.auditEvent.create({
        data: { actorId, action: "ASSIGNMENT_ENDED", targetType: "DoctorPatientAssignment", targetId: previous.id },
      });
      await tx.notification.create({
        data: { recipientId: previous.doctorId, type: "ASSIGNMENT_REPLACED", referenceId: previous.id },
      });
    }
    // The accepted relationship wins over all competing pending requests for
    // this patient. Retain them as cancelled and tell both parties so an old
    // request cannot later replace the newly accepted doctor unexpectedly.
    const competitors = await tx.doctorPatientAssignment.findMany({
      where: { patientId: assignment.patientId, status: "PENDING", id: { not: assignmentId } },
      select: { id: true, doctorId: true, patientId: true, initiatedById: true },
    });
    for (const competitor of competitors) {
      await tx.doctorPatientAssignment.update({
        where: { id: competitor.id },
        data: { status: "CANCELLED", endedAt: now, endedById: actorId },
      });
      await tx.auditEvent.create({
        data: { actorId, action: "ASSIGNMENT_CANCELLED", targetType: "DoctorPatientAssignment", targetId: competitor.id },
      });
      await tx.notification.createMany({
        data: [competitor.doctorId, competitor.patientId].filter((recipientId) => recipientId !== actorId).map((recipientId) => ({
          recipientId, type: "ASSIGNMENT_CANCELLED" as const, referenceId: competitor.id,
        })),
      });
    }
    await tx.doctorPatientAssignment.update({
      where: { id: assignmentId },
      data: { status: "ACTIVE", respondedAt: now },
    });
    await tx.auditEvent.create({
      data: { actorId, action: "ASSIGNMENT_ACCEPTED", targetType: "DoctorPatientAssignment", targetId: assignmentId },
    });
    await tx.notification.create({
      data: { recipientId: assignment.initiatedById, type: "ASSIGNMENT_ACCEPTED", referenceId: assignmentId },
    });
    return { expired: false };
  });
  if (result.expired) throw new GovernanceError(410, "This request has expired.");
}

export async function cancelAssignment(actorId: string, assignmentId: string): Promise<void> {
  await transitionOpenAssignment(actorId, assignmentId, "CANCELLED", undefined, "cancel");
}

export async function endAssignment(actorId: string, assignmentId: string, reason?: string): Promise<void> {
  await transitionOpenAssignment(actorId, assignmentId, "ENDED", reason, "end");
}

export async function revokeAssignment(adminId: string, assignmentId: string): Promise<void> {
  await transitionOpenAssignment(adminId, assignmentId, "REVOKED", undefined, "revoke");
}

async function transitionOpenAssignment(
  actorId: string,
  assignmentId: string,
  status: "CANCELLED" | "ENDED" | "REVOKED",
  reason: string | undefined,
  operation: "cancel" | "end" | "revoke",
): Promise<void> {
  const result = await serializable(async (tx) => {
    const initial = await tx.doctorPatientAssignment.findUnique({ where: { id: assignmentId }, select: { doctorId: true, patientId: true } });
    if (!initial) throw new GovernanceError(404, "Assignment not found.");
    await lockPair(tx, initial.doctorId, initial.patientId);
    const assignment = await tx.doctorPatientAssignment.findUnique({
      where: { id: assignmentId },
      select: { id: true, doctorId: true, patientId: true, initiatedById: true, status: true, requestedAt: true },
    });
    if (!assignment) throw new GovernanceError(404, "Assignment not found.");
    const now = new Date();
    if (operation === "cancel") {
      if (assignment.status !== "PENDING" || assignment.initiatedById !== actorId) {
        throw new GovernanceError(403, "Only the requester can cancel a pending request.");
      }
    } else if (operation === "end") {
      if (assignment.status !== "ACTIVE" || (actorId !== assignment.doctorId && actorId !== assignment.patientId)) {
        throw new GovernanceError(403, "Only a party to an active assignment can end it.");
      }
    } else if (assignment.status !== "ACTIVE") {
      throw new GovernanceError(409, "Only active assignments can be revoked.");
    }
    if (assignment.status === "PENDING" && pendingExpired(assignment.requestedAt, now)) {
      await expirePending(tx, assignment, now);
      return { expired: true };
    }

    await tx.doctorPatientAssignment.update({
      where: { id: assignmentId },
      data: { status, endedAt: now, endedById: actorId, ...(reason === undefined ? {} : { endReason: reason }) },
    });
    const action = status === "CANCELLED" ? "ASSIGNMENT_CANCELLED" : status === "ENDED" ? "ASSIGNMENT_ENDED" : "ASSIGNMENT_REVOKED";
    await tx.auditEvent.create({
      data: { actorId, action, targetType: "DoctorPatientAssignment", targetId: assignmentId },
    });
    const recipients = operation === "revoke"
      ? [assignment.doctorId, assignment.patientId]
      : [actorId === assignment.doctorId ? assignment.patientId : assignment.doctorId];
    await tx.notification.createMany({
      data: recipients.map((recipientId) => ({
        recipientId,
        type: status === "CANCELLED" ? "ASSIGNMENT_CANCELLED" as const : status === "ENDED" ? "ASSIGNMENT_ENDED" as const : "ASSIGNMENT_REVOKED" as const,
        referenceId: assignmentId,
      })),
    });
    return { expired: false };
  });
  if (result.expired) throw new GovernanceError(410, "This request has expired.");
}

function ageFromDateOfBirth(dateOfBirth: Date, today = new Date()): number {
  let age = today.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const beforeBirthday = today.getUTCMonth() < dateOfBirth.getUTCMonth() ||
    (today.getUTCMonth() === dateOfBirth.getUTCMonth() && today.getUTCDate() < dateOfBirth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

export async function listAssignments(userId: string) {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const expired = await tx.doctorPatientAssignment.findMany({
      where: { OR: [{ patientId: userId }, { doctorId: userId }], status: "PENDING", requestedAt: { lte: new Date(now.getTime() - PENDING_DAYS * 24 * 60 * 60 * 1000) } },
      select: { id: true, doctorId: true, patientId: true, requestedAt: true, status: true },
    });
    for (const assignment of expired) await expirePending(tx, assignment, now);
    const rows = await tx.doctorPatientAssignment.findMany({
      where: { OR: [{ patientId: userId }, { doctorId: userId }] },
      orderBy: { requestedAt: "desc" },
      take: 100,
      select: {
        id: true, doctorId: true, patientId: true, initiatedById: true,
        status: true, requestedAt: true, respondedAt: true, endedAt: true,
        doctor: { select: { doctorApplication: { select: { professionalName: true, registrationNumber: true, issuingCouncil: true, qualification: true } } } },
        patient: { select: { name: true, gender: true, genderDescription: true, dateOfBirth: true } },
      },
    });
    return rows.map((row) => {
      const isPatient = row.patientId === userId;
      const isDoctor = row.doctorId === userId;
      const activeDoctorView = isDoctor && row.status === "ACTIVE";
      return {
        id: row.id,
        status: row.status,
        requestedAt: row.requestedAt,
        respondedAt: row.respondedAt,
        endedAt: row.endedAt,
        canRespond: row.status === "PENDING" && row.initiatedById !== userId,
        canCancel: row.status === "PENDING" && row.initiatedById === userId,
        canEnd: row.status === "ACTIVE",
        doctor: isPatient ? { id: row.doctorId, ...row.doctor.doctorApplication } : undefined,
        patient: activeDoctorView ? {
          id: row.patientId,
          name: row.patient.name,
          age: row.patient.dateOfBirth ? ageFromDateOfBirth(row.patient.dateOfBirth, now) : null,
          gender: row.patient.gender,
          genderDescription: row.patient.gender === "SELF_DESCRIBE" ? row.patient.genderDescription : null,
        } : undefined,
        patientDetailsAvailable: activeDoctorView,
      };
    });
  });
}

export async function searchActiveDoctors(query = "") {
  const name = query.trim();
  const doctors = await prisma.user.findMany({
    where: {
      role: "DOCTOR",
      doctorProfile: { is: { status: "ACTIVE" } },
      doctorApplication: {
        is: {
          status: "APPROVED",
          ...(name ? { professionalName: { contains: name, mode: "insensitive" as const } } : {}),
        },
      },
    },
    take: 30,
    orderBy: { name: "asc" },
    select: {
      id: true,
      doctorApplication: { select: { professionalName: true, registrationNumber: true, issuingCouncil: true, qualification: true } },
    },
  });
  return doctors.map(({ id, doctorApplication }) => ({ id, ...doctorApplication }));
}
