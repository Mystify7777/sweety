import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import type { DoctorApplicationInput } from "./governance.schemas.js";

export class GovernanceError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "GovernanceError";
  }
}

function applicationCooldownDays(): number {
  const configured = Number(process.env.DOCTOR_APPLICATION_RETRY_DAYS ?? "7");
  return Number.isInteger(configured) && configured >= 1 && configured <= 365 ? configured : 7;
}

async function serializableGovernance<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const serializationFailure = error instanceof Prisma.PrismaClientKnownRequestError && (
        error.code === "P2034" ||
        (error.code === "P2010" && typeof error.meta?.code === "string" && error.meta.code === "40001")
      );
      if (serializationFailure && attempt < 2) continue;
      throw error;
    }
  }
}

export async function submitDoctorApplication(userId: string, input: DoctorApplicationInput) {
  return serializableGovernance(async (tx) => {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`);
    const applicant = await tx.user.findUnique({
      where: { id: userId },
      select: { role: true, doctorProfile: { select: { status: true } } },
    });
    if (!applicant) throw new GovernanceError(404, "User not found.");
    if (applicant.role !== "PATIENT" || applicant.doctorProfile) {
      throw new GovernanceError(403, "This account cannot submit a doctor application.");
    }

    // Applicant row is always locked before the one-per-user application row.
    const existingId = await tx.doctorApplication.findUnique({ where: { userId }, select: { id: true } });
    if (existingId) {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "DoctorApplication" WHERE "id" = ${existingId.id}::uuid FOR UPDATE`);
    }
    const existing = await tx.doctorApplication.findUnique({ where: { userId } });
    const now = new Date();
    let applicationId: string;
    let action: "DOCTOR_APPLICATION_SUBMITTED" | "DOCTOR_APPLICATION_RESUBMITTED";

    if (!existing) {
      const application = await tx.doctorApplication.create({
        data: { userId, ...input, status: "PENDING_APPROVAL", lastSubmittedAt: now },
        select: { id: true },
      });
      applicationId = application.id;
      action = "DOCTOR_APPLICATION_SUBMITTED";
    } else {
      if (existing.status !== "REJECTED") {
        throw new GovernanceError(409, "An application is already pending or has been approved.");
      }
      const eligibleAt = new Date(existing.reviewedAt ?? existing.updatedAt);
      eligibleAt.setDate(eligibleAt.getDate() + applicationCooldownDays());
      if (now < eligibleAt) {
        throw new GovernanceError(409, `You may resubmit after ${eligibleAt.toISOString()}.`);
      }
      const application = await tx.doctorApplication.update({
        where: { id: existing.id },
        data: {
          ...input,
          status: "PENDING_APPROVAL",
          reviewedById: null,
          reviewedAt: null,
          lastSubmittedAt: now,
        },
        select: { id: true },
      });
      applicationId = application.id;
      action = "DOCTOR_APPLICATION_RESUBMITTED";
    }

    await tx.auditEvent.create({
      data: { actorId: userId, action, targetType: "DoctorApplication", targetId: applicationId },
    });
    const admins = await tx.user.findMany({ where: { role: "ADMIN" }, select: { id: true } });
    if (admins.length) {
      await tx.notification.createMany({
        data: admins.map(({ id }) => ({
          recipientId: id,
          type: "DOCTOR_APPLICATION_SUBMITTED",
          referenceId: applicationId,
        })),
      });
    }
    return { id: applicationId, status: "PENDING_APPROVAL" as const };
  }).catch((error: unknown) => {
    if (isUniqueError(error)) throw new GovernanceError(409, "An application already exists for this account.");
    throw error;
  });
}

export async function listDoctorApplications(status?: "PENDING_APPROVAL" | "APPROVED" | "REJECTED") {
  return prisma.doctorApplication.findMany({
    ...(status ? { where: { status } } : { where: { status: "PENDING_APPROVAL" } }),
    orderBy: { createdAt: "asc" },
    take: 100,
    select: {
      id: true,
      userId: true,
      professionalName: true,
      registrationNumber: true,
      issuingCouncil: true,
      qualification: true,
      supportingDetails: true,
      status: true,
      createdAt: true,
      lastSubmittedAt: true,
      user: { select: { id: true, name: true, email: true } },
    },
  });
}

export async function getMyDoctorApplication(userId: string) {
  const application = await prisma.doctorApplication.findUnique({
    where: { userId },
    select: {
      id: true,
      professionalName: true,
      registrationNumber: true,
      issuingCouncil: true,
      qualification: true,
      supportingDetails: true,
      status: true,
      reviewedAt: true,
      lastSubmittedAt: true,
    },
  });
  const canResubmitAt = application?.status === "REJECTED"
    ? new Date((application.reviewedAt ?? application.lastSubmittedAt).getTime() + applicationCooldownDays() * 24 * 60 * 60 * 1000)
    : null;
  return application ? { ...application, canResubmitAt } : null;
}

export async function listGovernanceDoctors() {
  return prisma.user.findMany({
    where: { role: "DOCTOR" },
    orderBy: { name: "asc" },
    take: 100,
    select: {
      id: true,
      name: true,
      email: true,
      doctorProfile: { select: { status: true } },
      doctorApplication: { select: { professionalName: true, registrationNumber: true, issuingCouncil: true, qualification: true } },
    },
  });
}

export async function listGovernanceAssignments() {
  return prisma.doctorPatientAssignment.findMany({
    orderBy: { requestedAt: "desc" },
    take: 100,
    select: {
      id: true,
      patientId: true,
      doctorId: true,
      status: true,
      requestedAt: true,
      endedAt: true,
      doctor: { select: { name: true } },
    },
  });
}

export async function listAuditEvents() {
  return prisma.auditEvent.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, actorId: true, action: true, targetType: true, targetId: true, createdAt: true },
  });
}

export async function decideDoctorApplication(
  adminId: string,
  applicationId: string,
  decision: "approve" | "reject",
): Promise<void> {
  await serializableGovernance(async (tx) => {
    // Read the immutable applicant id, then acquire locks in the same order as
    // submission: applicant first, application second. Reread under both locks.
    const initial = await tx.doctorApplication.findUnique({ where: { id: applicationId }, select: { userId: true } });
    if (!initial) throw new GovernanceError(404, "Application not found.");
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${initial.userId}::uuid FOR UPDATE`);
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "DoctorApplication" WHERE "id" = ${applicationId}::uuid FOR UPDATE`);
    const [application, applicant] = await Promise.all([
      tx.doctorApplication.findUnique({
        where: { id: applicationId },
        select: { id: true, userId: true, status: true },
      }),
      tx.user.findUnique({ where: { id: initial.userId }, select: { role: true, doctorProfile: { select: { status: true } } } }),
    ]);
    if (!application) throw new GovernanceError(404, "Application not found.");
    if (!applicant || applicant.role !== "PATIENT" || applicant.doctorProfile) {
      throw new GovernanceError(409, "Applicant account is no longer eligible for review.");
    }
    if (application.status !== "PENDING_APPROVAL") {
      throw new GovernanceError(409, "Only pending applications can be reviewed.");
    }

    const now = new Date();
    const approved = decision === "approve";
    await tx.doctorApplication.update({
      where: { id: applicationId },
      data: {
        status: approved ? "APPROVED" : "REJECTED",
        reviewedById: adminId,
        reviewedAt: now,
      },
    });
    if (approved) {
      await tx.user.update({ where: { id: application.userId }, data: { role: "DOCTOR" } });
      await tx.doctorProfile.create({ data: { userId: application.userId, status: "ACTIVE" } });
    }
    await tx.auditEvent.create({
      data: {
        actorId: adminId,
        action: approved ? "DOCTOR_APPLICATION_APPROVED" : "DOCTOR_APPLICATION_REJECTED",
        targetType: "DoctorApplication",
        targetId: applicationId,
      },
    });
    await tx.notification.create({
      data: {
        recipientId: application.userId,
        type: approved ? "DOCTOR_APPLICATION_APPROVED" : "DOCTOR_APPLICATION_REJECTED",
        referenceId: applicationId,
      },
    });
  });
}

export async function setDoctorSuspended(adminId: string, doctorId: string, suspended: boolean): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // Assignment acceptance takes the same doctor row lock first. Therefore
    // suspension cannot race an acceptance into creating lasting access.
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${doctorId}::uuid FOR UPDATE`);
    const doctor = await tx.user.findUnique({
      where: { id: doctorId },
      select: { role: true, doctorProfile: { select: { status: true } } },
    });
    if (!doctor || doctor.role !== "DOCTOR" || !doctor.doctorProfile) {
      throw new GovernanceError(404, "Doctor not found.");
    }
    const expected = suspended ? "ACTIVE" : "SUSPENDED";
    if (doctor.doctorProfile.status !== expected) {
      throw new GovernanceError(409, suspended ? "Doctor is already suspended." : "Doctor is not suspended.");
    }
    await tx.doctorProfile.update({
      where: { userId: doctorId },
      data: { status: suspended ? "SUSPENDED" : "ACTIVE" },
    });
    if (suspended) {
      const openAssignments = await tx.doctorPatientAssignment.findMany({
        where: { doctorId, status: { in: ["ACTIVE", "PENDING"] } },
        select: { id: true, patientId: true, status: true },
      });
      const now = new Date();
      for (const assignment of openAssignments) {
        const wasActive = assignment.status === "ACTIVE";
        const nextStatus = wasActive ? "REVOKED" : "CANCELLED";
        await tx.doctorPatientAssignment.update({
          where: { id: assignment.id },
          data: { status: nextStatus, endedAt: now, endedById: adminId },
        });
        await tx.auditEvent.create({
          data: {
            actorId: adminId,
            action: wasActive ? "ASSIGNMENT_REVOKED" : "ASSIGNMENT_CANCELLED",
            targetType: "DoctorPatientAssignment",
            targetId: assignment.id,
          },
        });
        await tx.notification.create({
          data: {
            recipientId: assignment.patientId,
            type: wasActive ? "ASSIGNMENT_REVOKED" : "ASSIGNMENT_CANCELLED",
            referenceId: assignment.id,
          },
        });
      }
    }
    await tx.auditEvent.create({
      data: {
        actorId: adminId,
        action: suspended ? "DOCTOR_SUSPENDED" : "DOCTOR_REINSTATED",
        targetType: "Doctor",
        targetId: doctorId,
      },
    });
    await tx.notification.create({
      data: {
        recipientId: doctorId,
        type: suspended ? "DOCTOR_SUSPENDED" : "DOCTOR_REINSTATED",
        referenceId: doctorId,
      },
    });
  });
}

export function isUniqueError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
