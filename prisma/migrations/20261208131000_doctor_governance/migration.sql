CREATE TYPE "DoctorApplicationStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'REJECTED');
CREATE TYPE "DoctorStatus" AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE "AuditAction" AS ENUM (
  'DOCTOR_APPLICATION_SUBMITTED', 'DOCTOR_APPLICATION_RESUBMITTED',
  'DOCTOR_APPLICATION_APPROVED', 'DOCTOR_APPLICATION_REJECTED',
  'DOCTOR_SUSPENDED', 'DOCTOR_REINSTATED',
  'ASSIGNMENT_REQUESTED', 'ASSIGNMENT_ACCEPTED', 'ASSIGNMENT_REJECTED',
  'ASSIGNMENT_CANCELLED', 'ASSIGNMENT_EXPIRED', 'ASSIGNMENT_ENDED', 'ASSIGNMENT_REVOKED',
  'INVITATION_CREATED', 'INVITATION_REVOKED', 'INVITATION_REDEEMED',
  'DOCTOR_PATIENT_READINGS_ACCESSED', 'DOCTOR_PATIENT_REPORT_ACCESSED'
);
CREATE TYPE "NotificationType" AS ENUM (
  'DOCTOR_APPLICATION_SUBMITTED', 'DOCTOR_APPLICATION_APPROVED', 'DOCTOR_APPLICATION_REJECTED',
  'DOCTOR_SUSPENDED', 'DOCTOR_REINSTATED',
  'ASSIGNMENT_REQUEST_RECEIVED', 'ASSIGNMENT_ACCEPTED', 'ASSIGNMENT_REJECTED',
  'ASSIGNMENT_CANCELLED', 'ASSIGNMENT_EXPIRED', 'ASSIGNMENT_REPLACED', 'ASSIGNMENT_ENDED', 'ASSIGNMENT_REVOKED'
);

CREATE TABLE "DoctorApplication" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "professionalName" TEXT NOT NULL,
  "registrationNumber" TEXT NOT NULL,
  "issuingCouncil" TEXT NOT NULL,
  "qualification" TEXT NOT NULL,
  "supportingDetails" TEXT,
  "status" "DoctorApplicationStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
  "reviewedById" UUID,
  "reviewedAt" TIMESTAMP(3),
  "lastSubmittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DoctorApplication_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DoctorProfile" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "status" "DoctorStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DoctorProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AuditEvent" (
  "id" UUID NOT NULL,
  "actorId" UUID,
  "action" "AuditAction" NOT NULL,
  "targetType" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Notification" (
  "id" UUID NOT NULL,
  "recipientId" UUID NOT NULL,
  "type" "NotificationType" NOT NULL,
  "referenceId" TEXT,
  "readAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DoctorApplication_userId_key" ON "DoctorApplication"("userId");
CREATE INDEX "DoctorApplication_status_createdAt_idx" ON "DoctorApplication"("status", "createdAt");
CREATE UNIQUE INDEX "DoctorProfile_userId_key" ON "DoctorProfile"("userId");
CREATE INDEX "AuditEvent_targetType_targetId_createdAt_idx" ON "AuditEvent"("targetType", "targetId", "createdAt");
CREATE INDEX "AuditEvent_actorId_createdAt_idx" ON "AuditEvent"("actorId", "createdAt");
CREATE INDEX "Notification_recipientId_createdAt_idx" ON "Notification"("recipientId", "createdAt");

ALTER TABLE "DoctorApplication" ADD CONSTRAINT "DoctorApplication_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DoctorApplication" ADD CONSTRAINT "DoctorApplication_reviewedById_fkey"
  FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DoctorProfile" ADD CONSTRAINT "DoctorProfile_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_actorId_fkey"
  FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_recipientId_fkey"
  FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
