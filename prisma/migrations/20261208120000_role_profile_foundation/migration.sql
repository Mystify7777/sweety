-- Existing accounts remain patients. Public registration cannot select a role.
CREATE TYPE "UserRole" AS ENUM ('PATIENT', 'DOCTOR', 'ADMIN');
CREATE TYPE "PatientGender" AS ENUM ('FEMALE', 'MALE', 'SELF_DESCRIBE', 'PREFER_NOT_TO_SAY');

ALTER TABLE "User"
  ADD COLUMN "role" "UserRole" NOT NULL DEFAULT 'PATIENT',
  ADD COLUMN "gender" "PatientGender",
  ADD COLUMN "genderDescription" TEXT,
  ADD COLUMN "dateOfBirth" DATE;

ALTER TABLE "User"
  ADD CONSTRAINT "User_genderDescription_requires_self_describe"
  CHECK ("genderDescription" IS NULL OR "gender" = 'SELF_DESCRIBE');
