CREATE TYPE "AssignmentStatus" AS ENUM (
  'PENDING', 'ACTIVE', 'REJECTED', 'CANCELLED', 'EXPIRED', 'ENDED', 'REVOKED'
);

CREATE TABLE "DoctorPatientAssignment" (
  "id" UUID NOT NULL,
  "doctorId" UUID NOT NULL,
  "patientId" UUID NOT NULL,
  "initiatedById" UUID NOT NULL,
  "status" "AssignmentStatus" NOT NULL DEFAULT 'PENDING',
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "respondedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "endedById" UUID,
  "endReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DoctorPatientAssignment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DoctorPatientAssignment_distinct_users_check" CHECK ("doctorId" <> "patientId")
);

CREATE TABLE "PatientInvitation" (
  "id" UUID NOT NULL,
  "patientId" UUID NOT NULL,
  "codeHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PatientInvitation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PatientInvitation_codeHash_key" ON "PatientInvitation"("codeHash");
CREATE INDEX "PatientInvitation_patientId_expiresAt_idx" ON "PatientInvitation"("patientId", "expiresAt");
CREATE INDEX "DoctorPatientAssignment_doctorId_status_requestedAt_idx" ON "DoctorPatientAssignment"("doctorId", "status", "requestedAt");
CREATE INDEX "DoctorPatientAssignment_patientId_status_requestedAt_idx" ON "DoctorPatientAssignment"("patientId", "status", "requestedAt");

-- The primary concurrency guarantee: app transactions serialize on the patient,
-- and PostgreSQL remains the final guard if application logic races or regresses.
CREATE UNIQUE INDEX "DoctorPatientAssignment_one_active_per_patient"
  ON "DoctorPatientAssignment"("patientId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "DoctorPatientAssignment_no_duplicate_pending_pair"
  ON "DoctorPatientAssignment"("doctorId", "patientId") WHERE "status" = 'PENDING';

ALTER TABLE "DoctorPatientAssignment" ADD CONSTRAINT "DoctorPatientAssignment_doctorId_fkey"
  FOREIGN KEY ("doctorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DoctorPatientAssignment" ADD CONSTRAINT "DoctorPatientAssignment_patientId_fkey"
  FOREIGN KEY ("patientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DoctorPatientAssignment" ADD CONSTRAINT "DoctorPatientAssignment_initiatedById_fkey"
  FOREIGN KEY ("initiatedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DoctorPatientAssignment" ADD CONSTRAINT "DoctorPatientAssignment_endedById_fkey"
  FOREIGN KEY ("endedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PatientInvitation" ADD CONSTRAINT "PatientInvitation_patientId_fkey"
  FOREIGN KEY ("patientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
