import bcrypt from "bcryptjs";

import "../config/env.js";
import { prisma } from "../lib/prisma.js";

const DEMO_PASSWORD = "SweetySmoke2026!";
const patients = [
  { name: "Aarav Mehta", email: "smoke.patient1@example.test", gender: "MALE" as const, dateOfBirth: new Date("1990-04-12T00:00:00.000Z") },
  { name: "Diya Sharma", email: "smoke.patient2@example.test", gender: "FEMALE" as const, dateOfBirth: new Date("1985-09-23T00:00:00.000Z") },
  { name: "Kabir Rao", email: "smoke.patient3@example.test", gender: "MALE" as const, dateOfBirth: new Date("1978-01-05T00:00:00.000Z") },
  { name: "Mira Nair", email: "smoke.patient4@example.test", gender: "FEMALE" as const, dateOfBirth: new Date("1995-07-18T00:00:00.000Z") },
  { name: "Ishaan Das", email: "smoke.patient5@example.test", gender: "MALE" as const, dateOfBirth: new Date("1982-11-30T00:00:00.000Z") },
];

const doctors = [
  { name: "Dr. Anika Iyer", email: "smoke.doctor1@example.test", professionalName: "Anika Iyer", registrationNumber: "SMOKE-MC-1001" },
  { name: "Dr. Rohan Kapoor", email: "smoke.doctor2@example.test", professionalName: "Rohan Kapoor", registrationNumber: "SMOKE-MC-1002" },
];

const slots = ["MORNING", "AFTER_BREAKFAST", "AFTER_LUNCH", "AFTER_DINNER"] as const;
const glucoseByPatient = [
  [132, 148, 139, 126],
  [118, 136, 129, 121],
  [145, 162, 151, 140],
  [109, 127, 120, 113],
  [138, 154, 143, 131],
];

async function main(): Promise<void> {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);

  const admin = await prisma.user.upsert({
    where: { email: "smoke.admin@example.test" },
    update: { name: "Sweety Smoke Admin", role: "ADMIN", passwordHash },
    create: { name: "Sweety Smoke Admin", email: "smoke.admin@example.test", passwordHash, role: "ADMIN" },
  });

  const patientUsers = [];
  for (const patient of patients) {
    const user = await prisma.user.upsert({
      where: { email: patient.email },
      update: { name: patient.name, role: "PATIENT", passwordHash, gender: patient.gender, dateOfBirth: patient.dateOfBirth },
      create: { ...patient, passwordHash, role: "PATIENT" },
    });
    patientUsers.push(user);

    // Exactly ten dates, each with the four app-supported daily glucose slots.
    for (let daysAgo = 9; daysAgo >= 0; daysAgo -= 1) {
      const date = new Date();
      date.setUTCHours(0, 0, 0, 0);
      date.setUTCDate(date.getUTCDate() - daysAgo);
      const dayOffset = 9 - daysAgo;
      await Promise.all(slots.map((slot, slotIndex) => prisma.reading.upsert({
        where: { userId_date_slot: { userId: user.id, date, slot } },
        update: { value: glucoseByPatient[patientUsers.length - 1]![slotIndex]! + (dayOffset % 3) * 2 },
        create: { userId: user.id, date, slot, value: glucoseByPatient[patientUsers.length - 1]![slotIndex]! + (dayOffset % 3) * 2 },
      })));
    }
  }

  const doctorUsers = [];
  for (const [index, doctor] of doctors.entries()) {
    const user = await prisma.user.upsert({
      where: { email: doctor.email },
      update: { name: doctor.name, role: "DOCTOR", passwordHash },
      create: { name: doctor.name, email: doctor.email, passwordHash, role: "DOCTOR" },
    });
    doctorUsers.push(user);
    await prisma.doctorProfile.upsert({ where: { userId: user.id }, update: { status: "ACTIVE" }, create: { userId: user.id, status: "ACTIVE" } });
    await prisma.doctorApplication.upsert({
      where: { userId: user.id },
      update: {
        professionalName: doctor.professionalName,
        registrationNumber: doctor.registrationNumber,
        issuingCouncil: "Smoke Test Medical Council",
        qualification: "MBBS",
        status: "APPROVED",
        reviewedById: admin.id,
        reviewedAt: new Date(),
      },
      create: {
        userId: user.id,
        professionalName: doctor.professionalName,
        registrationNumber: doctor.registrationNumber,
        issuingCouncil: "Smoke Test Medical Council",
        qualification: "MBBS",
        status: "APPROVED",
        reviewedById: admin.id,
        reviewedAt: new Date(),
      },
    });

    const assignedPatients = index === 0 ? patientUsers.slice(0, 3) : patientUsers.slice(3, 5);
    for (const patient of assignedPatients) {
      const existing = await prisma.doctorPatientAssignment.findFirst({
        where: { doctorId: user.id, patientId: patient.id, status: "ACTIVE" },
        select: { id: true },
      });
      if (existing) continue;
      await prisma.doctorPatientAssignment.create({
        data: {
          doctorId: user.id,
          patientId: patient.id,
          initiatedById: user.id,
          status: "ACTIVE",
          respondedAt: new Date(),
        },
      });
    }
  }

  process.stdout.write(`Smoke-test data ready: 5 patients (40 readings each), 2 doctors (3 and 2 assigned patients), 1 admin.\nLogin password for all seed accounts: ${DEMO_PASSWORD}\n`);
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Smoke-test seed failed."}\n`);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
