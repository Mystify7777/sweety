import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { GovernanceError } from "../governance/governance.service.js";
import { formatCalendarDate } from "../readings/readings.schemas.js";
import type { ListReadingsQuery } from "../readings/readings.schemas.js";
import { todayInTimeZone } from "../readings/readings.timezone.js";
import { ReadingSlot } from "../../generated/prisma/enums.js";
import { averageOf } from "../reports/reports.service.js";
import { computeReportPeriods } from "../reports/reports.periods.js";
import type { DateRange } from "../reports/reports.periods.js";

function ageFromDateOfBirth(dateOfBirth: Date, today = new Date()): number {
  let age = today.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  if (today.getUTCMonth() < dateOfBirth.getUTCMonth() ||
    (today.getUTCMonth() === dateOfBirth.getUTCMonth() && today.getUTCDate() < dateOfBirth.getUTCDate())) age -= 1;
  return age;
}

async function authorizeAndDescribePatient(tx: Prisma.TransactionClient, doctorId: string, patientId: string) {
  // Shared locks let concurrent reads proceed. Suspension updates this profile
  // row; assignment end/revoke updates the assignment row. Holding both locks
  // through the data query linearizes access against immediate revocation.
  await tx.$queryRaw(Prisma.sql`SELECT "userId" FROM "DoctorProfile" WHERE "userId" = ${doctorId}::uuid FOR SHARE`);
  const doctor = await tx.user.findUnique({
    where: { id: doctorId },
    select: { role: true, doctorProfile: { select: { status: true } } },
  });
  if (doctor?.role !== "DOCTOR" || doctor.doctorProfile?.status !== "ACTIVE") {
    throw new GovernanceError(403, "Doctor account is not active.");
  }
  const assignment = await tx.doctorPatientAssignment.findFirst({
    where: { doctorId, patientId, status: "ACTIVE" },
    select: { id: true },
  });
  if (!assignment) throw new GovernanceError(404, "Active patient assignment not found.");
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "DoctorPatientAssignment" WHERE "id" = ${assignment.id}::uuid AND "status" = 'ACTIVE' FOR SHARE`);
  // Recheck after waiting for a concurrent transition to finish.
  const stillActive = await tx.doctorPatientAssignment.findFirst({
    where: { id: assignment.id, doctorId, patientId, status: "ACTIVE" },
    select: { id: true },
  });
  if (!stillActive) throw new GovernanceError(404, "Active patient assignment not found.");
  const patient = await tx.user.findUnique({
    where: { id: patientId },
    select: { id: true, name: true, role: true, gender: true, genderDescription: true, dateOfBirth: true },
  });
  if (!patient || patient.role !== "PATIENT") throw new GovernanceError(404, "Active patient assignment not found.");
  return { assignmentId: assignment.id, patient };
}

function doctorPatientSummary(patient: {
  id: string; name: string; gender: string | null; genderDescription: string | null; dateOfBirth: Date | null;
}) {
  return {
    id: patient.id,
    name: patient.name,
    age: patient.dateOfBirth ? ageFromDateOfBirth(patient.dateOfBirth) : null,
    gender: patient.gender,
    genderDescription: patient.gender === "SELF_DESCRIBE" ? patient.genderDescription : null,
  };
}

async function recordAccess(tx: Prisma.TransactionClient, doctorId: string, assignmentId: string, action: "DOCTOR_PATIENT_READINGS_ACCESSED" | "DOCTOR_PATIENT_REPORT_ACCESSED") {
  await tx.auditEvent.create({
    data: { actorId: doctorId, action, targetType: "DoctorPatientAssignment", targetId: assignmentId },
  });
}

export async function getAssignedPatientReadings(doctorId: string, patientId: string, query: ListReadingsQuery) {
  return prisma.$transaction(async (tx) => {
    const { assignmentId, patient } = await authorizeAndDescribePatient(tx, doctorId, patientId);
    await recordAccess(tx, doctorId, assignmentId, "DOCTOR_PATIENT_READINGS_ACCESSED");
    const where: Prisma.ReadingWhereInput = { userId: patientId };
    if (query.slot) where.slot = query.slot;
    if (query.from || query.to) where.date = {
      ...(query.from && { gte: query.from }),
      ...(query.to && { lte: query.to }),
    };
    const [rows, total] = await Promise.all([
      tx.reading.findMany({
        where,
        select: { id: true, date: true, slot: true, value: true, createdAt: true, updatedAt: true },
        orderBy: [{ date: "desc" }, { slot: "desc" }],
        take: query.limit,
        skip: query.offset,
      }),
      tx.reading.count({ where }),
    ]);
    return {
      patient: doctorPatientSummary(patient),
      readings: rows.map((row) => ({ ...row, date: formatCalendarDate(row.date) })),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  });
}

export async function getAssignedPatientReports(
  doctorId: string,
  patientId: string,
  timeZone: string,
  date?: string,
) {
  return prisma.$transaction(async (tx) => {
    const { assignmentId, patient } = await authorizeAndDescribePatient(tx, doctorId, patientId);
    await recordAccess(tx, doctorId, assignmentId, "DOCTOR_PATIENT_REPORT_ACCESSED");
    const now = new Date();
    const anchor = date ?? todayInTimeZone(timeZone, now);
    const periods = computeReportPeriods(anchor);
    const utcMidnight = (day: string) => new Date(`${day}T00:00:00.000Z`);
    const summarize = async (range: DateRange) => {
      const stats = await tx.reading.aggregate({
        where: { userId: patientId, date: { gte: utcMidnight(range.from), lte: utcMidnight(range.to) } },
        _count: { _all: true }, _sum: { value: true }, _min: { value: true }, _max: { value: true },
      });
      const count = stats._count._all;
      const sum = stats._sum.value;
      return {
        ...range,
        highest: stats._max.value,
        lowest: stats._min.value,
        average: count > 0 && sum !== null ? averageOf(sum, count) : null,
        count,
      };
    };
    const [today, monthToDate, previousMonth] = await Promise.all([
      summarize(periods.today), summarize(periods.monthToDate), summarize(periods.previousMonth),
    ]);
    const reports = { timezone: timeZone, today, monthToDate, previousMonth };
    if (date === undefined) return { patient: doctorPatientSummary(patient), ...reports };
    const day = utcMidnight(date);
    const daily = await tx.reading.findMany({
      where: { userId: patientId, date: day },
      select: { id: true, date: true, slot: true, value: true, createdAt: true, updatedAt: true },
      orderBy: { slot: "asc" },
    });
    const slotOrder = Object.values(ReadingSlot);
    const readings = [...daily]
      .sort((a, b) => slotOrder.indexOf(a.slot) - slotOrder.indexOf(b.slot))
      .map((row) => ({ ...row, date: formatCalendarDate(row.date) }));
    return {
      patient: doctorPatientSummary(patient),
      timezone: timeZone,
      date,
      today: { ...today, readings },
      monthToDate,
      previousMonth,
    };
  });
}
