import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "../../src/lib/prisma.js";
import { decideDoctorApplication, GovernanceError, setDoctorSuspended, submitDoctorApplication } from "../../src/modules/governance/governance.service.js";
import { getAssignedPatientReadings } from "../../src/modules/doctor-data/doctor-data.service.js";

const createdUserIds: string[] = [];

async function user(role: "PATIENT" | "DOCTOR" | "ADMIN", tag: string) {
  const row = await prisma.user.create({
    data: { name: tag, email: `${tag}-${randomUUID()}@example.test`, passwordHash: "not-used", role },
    select: { id: true },
  });
  createdUserIds.push(row.id);
  return row.id;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function waitForReadingLockWait(): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND query ILIKE '%"Reading"%'
      ) AS waiting
    `;
    if (rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Doctor data read did not reach the blocked reading query in time.");
}

describe("PostgreSQL doctor concurrency", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    if (createdUserIds.length) await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
  });

  it("serializes resubmission and review using the applicant-then-application lock order", async () => {
    const adminId = await user("ADMIN", "reviewer");
    const patientId = await user("PATIENT", "applicant");
    const old = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const application = await prisma.doctorApplication.create({
      data: {
        userId: patientId,
        professionalName: "Clinician",
        registrationNumber: "REG-1",
        issuingCouncil: "Council",
        qualification: "MD",
        status: "REJECTED",
        reviewedAt: old,
        lastSubmittedAt: old,
      },
      select: { id: true },
    });
    const input = { professionalName: "Clinician Updated", registrationNumber: "REG-1", issuingCouncil: "Council", qualification: "MD" };

    const outcomes = await Promise.allSettled([
      submitDoctorApplication(patientId, input),
      decideDoctorApplication(adminId, application.id, "approve"),
    ]);
    const unexpected = outcomes.filter((result) => result.status === "rejected" && !(result.reason instanceof GovernanceError && [403, 409].includes(result.reason.status)));
    expect(unexpected).toEqual([]);

    const [latestApplication, latestUser] = await Promise.all([
      prisma.doctorApplication.findUniqueOrThrow({ where: { id: application.id }, select: { status: true } }),
      prisma.user.findUniqueOrThrow({ where: { id: patientId }, select: { role: true, doctorProfile: { select: { status: true } } } }),
    ]);
    if (latestApplication.status === "APPROVED") {
      expect(latestUser).toMatchObject({ role: "DOCTOR", doctorProfile: { status: "ACTIVE" } });
    } else {
      expect(latestApplication.status).toBe("PENDING_APPROVAL");
      expect(latestUser).toMatchObject({ role: "PATIENT", doctorProfile: null });
    }
  });

  it("revalidates applicant role while holding the applicant lock", async () => {
    const adminId = await user("ADMIN", "role-reviewer");
    const patientId = await user("PATIENT", "role-changed-applicant");
    const application = await prisma.doctorApplication.create({
      data: {
        userId: patientId,
        professionalName: "Clinician",
        registrationNumber: "REG-2",
        issuingCouncil: "Council",
        qualification: "MD",
      },
      select: { id: true },
    });
    await prisma.user.update({ where: { id: patientId }, data: { role: "ADMIN" } });

    await expect(decideDoctorApplication(adminId, application.id, "reject"))
      .rejects.toMatchObject({ status: 409 });
    await expect(prisma.doctorApplication.findUniqueOrThrow({ where: { id: application.id }, select: { status: true } }))
      .resolves.toEqual({ status: "PENDING_APPROVAL" });
  });

  it("lets a read hold shared authorization locks while suspension waits, without user-row read locks", async () => {
    const adminId = await user("ADMIN", "suspender");
    const doctorId = await user("DOCTOR", "doctor");
    const patientId = await user("PATIENT", "patient");
    await prisma.doctorProfile.create({ data: { userId: doctorId, status: "ACTIVE" } });
    const assignment = await prisma.doctorPatientAssignment.create({
      data: { doctorId, patientId, initiatedById: patientId, status: "ACTIVE" },
      select: { id: true },
    });
    await prisma.reading.create({ data: { userId: patientId, date: new Date("2026-01-01T00:00:00Z"), slot: "MORNING", value: 105 } });

    const locked = deferred();
    const release = deferred();
    const blocker = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "Reading" IN ACCESS EXCLUSIVE MODE`;
      locked.resolve();
      await release.promise;
    });
    await locked.promise;

    const reading = getAssignedPatientReadings(doctorId, patientId, { limit: 50, offset: 0 });
    await waitForReadingLockWait(); // auth checks have passed; data query is held behind Reading table lock
    const suspended = setDoctorSuspended(adminId, doctorId, true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await prisma.doctorProfile.findUniqueOrThrow({ where: { userId: doctorId }, select: { status: true } })).toEqual({ status: "ACTIVE" });

    release.resolve();
    await blocker;
    const result = await reading;
    await suspended;

    expect(result.readings).toHaveLength(1);
    await expect(prisma.doctorProfile.findUniqueOrThrow({ where: { userId: doctorId }, select: { status: true } })).resolves.toEqual({ status: "SUSPENDED" });
    await expect(prisma.doctorPatientAssignment.findUniqueOrThrow({ where: { id: assignment.id }, select: { status: true } })).resolves.toEqual({ status: "REVOKED" });
    await expect(getAssignedPatientReadings(doctorId, patientId, { limit: 50, offset: 0 })).rejects.toMatchObject({ status: 403 });
  });
});
