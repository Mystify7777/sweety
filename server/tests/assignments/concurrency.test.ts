import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "../../src/generated/prisma/client.js";
import { fakePrisma } from "../helpers/fake-prisma.js";
import { respondToAssignment } from "../../src/modules/assignments/assignments.service.js";
import { GovernanceError } from "../../src/modules/governance/governance.service.js";

const doctorId = randomUUID();
const patientId = randomUUID();
const assignmentId = randomUUID();
const previousId = randomUUID();
const otherRequestId = randomUUID();

const state = vi.hoisted(() => ({ tx: null as Record<string, any> | null }));

function makeTransaction(doctorStatus: "ACTIVE" | "SUSPENDED" = "ACTIVE") {
  const assignment = {
    id: assignmentId,
    doctorId,
    patientId,
    initiatedById: patientId,
    status: "PENDING",
    requestedAt: new Date(),
  };
  state.tx = {
    $queryRaw: vi.fn(async () => []),
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
      where.id === doctorId
        ? { role: "DOCTOR", doctorProfile: { status: doctorStatus } }
        : { role: "PATIENT" }) },
    doctorPatientAssignment: {
      findUnique: vi.fn(async () => assignment),
      findFirst: vi.fn(async () => ({ id: previousId, doctorId: randomUUID() })),
      findMany: vi.fn(async () => [{ id: otherRequestId, doctorId: randomUUID(), patientId, initiatedById: patientId }]),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({ id: where.id, ...data })),
    },
    auditEvent: { create: vi.fn(async () => ({ id: randomUUID() })) },
    notification: {
      create: vi.fn(async () => ({ id: randomUUID() })),
      createMany: vi.fn(async () => ({ count: 2 })),
    },
  };
  return state.tx;
}

function installTransactionRunner(failOnce = false, doctorStatus: "ACTIVE" | "SUSPENDED" = "ACTIVE") {
  let calls = 0;
  vi.spyOn(fakePrisma, "$transaction").mockImplementation(async (arg: unknown, options?: unknown) => {
    calls += 1;
    if (failOnce && calls === 1) {
      throw new Prisma.PrismaClientKnownRequestError("serialization failure", {
        code: "P2034",
        clientVersion: "test",
      });
    }
    if (typeof arg !== "function") throw new Error("Expected interactive transaction.");
    const result = await (arg as (tx: unknown) => Promise<unknown>)(makeTransaction(doctorStatus));
    return result;
  });
  return () => calls;
}

describe("assignment acceptance concurrency controls", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("serializes locks in doctor-then-patient order and atomically replaces/cancels competing requests", async () => {
    const calls = installTransactionRunner();

    await respondToAssignment(doctorId, assignmentId, "accept");

    expect(calls()).toBe(1);
    const tx = state.tx!;
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    const lockValues = tx.$queryRaw.mock.calls.map(([query]: [{ values: unknown[] }]) => query.values[0]);
    expect(lockValues).toEqual([doctorId, patientId]);
    const writes = tx.doctorPatientAssignment.update.mock.calls.map(([call]: [{ where: { id: string }; data: Record<string, unknown> }]) => ({ id: call.where.id, ...call.data }));
    expect(writes).toContainEqual(expect.objectContaining({ id: previousId, status: "ENDED", endedById: patientId }));
    expect(writes).toContainEqual(expect.objectContaining({ id: otherRequestId, status: "CANCELLED" }));
    expect(writes).toContainEqual(expect.objectContaining({ id: assignmentId, status: "ACTIVE" }));
    expect(tx.auditEvent.create).toHaveBeenCalled();
    expect(tx.notification.createMany).toHaveBeenCalled();
  });

  it("retries PostgreSQL serialization failures and requests SERIALIZABLE isolation", async () => {
    const calls = installTransactionRunner(true);

    await respondToAssignment(doctorId, assignmentId, "accept");

    expect(calls()).toBe(2);
    const options = (fakePrisma.$transaction as unknown as { mock: { calls: unknown[][] } }).mock.calls[1]?.[1] as { isolationLevel: string };
    expect(options.isolationLevel).toBe(Prisma.TransactionIsolationLevel.Serializable);
  });

  it("rechecks doctor status under the lock and refuses a suspended doctor", async () => {
    installTransactionRunner(false, "SUSPENDED");

    await expect(respondToAssignment(doctorId, assignmentId, "accept")).rejects.toBeInstanceOf(GovernanceError);
    expect(state.tx!.doctorPatientAssignment.update).not.toHaveBeenCalled();
    expect(state.tx!.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it("has a PostgreSQL partial unique index as the final one-active-assignment guard", () => {
    const migration = readFileSync(resolve(process.cwd(), "../prisma/migrations/20261208140000_assignments/migration.sql"), "utf8");
    expect(migration).toMatch(/CREATE UNIQUE INDEX "DoctorPatientAssignment_one_active_per_patient"/);
    expect(migration).toMatch(/ON "DoctorPatientAssignment"\("patientId"\) WHERE "status" = 'ACTIVE'/);
  });
});
