# Doctor, administrator, and patient profile rules

## Roles and access

`User.role` is mutually exclusive: `PATIENT`, `DOCTOR`, or `ADMIN`. Public
registration always creates a patient. Doctor applications do not grant doctor
permissions until an administrator approves them; approval changes the role and
creates the active doctor profile in one transaction. A doctor account does not
also have patient permissions.

| Account state | Own glucose data | Patient lookup and assignment | Patient glucose data | Governance |
| --- | --- | --- | --- | --- |
| Patient | Read and manage own | Search approved doctors; request/end relationships; create/revoke invitation codes | No | Apply to become a doctor |
| Active doctor | No | Manage requests and own relationships | Read-only, active assignments only | No |
| Suspended doctor | No | No new or accepted requests; assignments are ended | No | No |
| Pending/rejected applicant | Patient permissions remain until approval | No doctor functions | No | Application status/details |
| Administrator | No | Revoke active assignments | Never | Review applications, suspend/reinstate doctors, inspect audit events |

Administrator data queries do not select readings, reports, patient gender,
date of birth, or derived age. Doctor responses include patient name and,
when available, server-derived age and gender only while the assignment is
active. Date of birth is never returned to doctors. Under-18 handling is
**unresolved**: there is no age-based access restriction or guardian workflow.

## Doctor applications and provisioning

Applications contain professional display name, registration number, issuing
council, qualification, and supporting text. File uploads are deferred; no
external storage is used. Rejected applicants may resubmit after the configured
`DOCTOR_APPLICATION_RETRY_DAYS` cooldown (7 days by default). Resubmission
updates the single application record; prior submission and decision events
remain in the audit log. An approved or suspended doctor cannot create a new
application. Suspension never changes the account role to patient.

`npm run seed:admin -w server` reads `ADMIN_NAME`, `ADMIN_EMAIL`, and
`ADMIN_PASSWORD`. It creates a missing account; an existing admin is a no-op;
an existing patient or doctor causes a clear failure. It never overwrites an
existing password or role.

## Assignments and invitations

- Patient-initiated: patient chooses an approved doctor; that doctor accepts or
  rejects.
- Doctor-initiated: patient creates a random single-use invitation; the doctor
  enters it to request assignment; the patient accepts or rejects.
- Pending requests give no glucose-data access. Requests expire after 30 days.
  On acceptance, pending competing requests for the patient are cancelled and
  both parties to each cancelled request are notified.
- Accepting a replacement ends the old assignment and activates the new one in
  one transaction. Either party can end an active relationship. A requester
  can cancel their pending request. Each operation preserves history; explicit
  cancellation notifies the other party, not the cancelling party.
- Rejected relationship retries wait `ASSIGNMENT_RETRY_COOLDOWN_DAYS` (7 days by
  default). Ended assignments cannot be reactivated.
- Invitation secrets contain 256 random bits, are shown only at creation, and
  are SHA-256 hashed at rest. Default expiry is 24 hours and is configurable
  with `PATIENT_INVITATION_EXPIRY_HOURS`. Patients can revoke unused codes.
  Creation is limited to 5 per patient account per hour. Redemption attempts
  are limited to 10 per normalized source IP per 15 minutes (IPv6 addresses are
  grouped by `/64`). Both fixed-window limits use bounded in-process memory,
  reset on restart, and are not shared between API instances. The thresholds
  are fixed policy values, not environment overrides. Codes are never written
  to logs or audit events.
- Assignment acceptance locks the doctor and patient rows in a consistent
  order, rechecks current role/status in a serializable transaction, retries
  serialization failures, and records changes atomically. PostgreSQL enforces
  one active doctor per patient with a partial unique index, and prevents
  duplicate pending pairs with a second partial index.

Suspension takes the same doctor row lock used by acceptance. It ends active
assignments and cancels pending requests in the suspension transaction,
notifies affected patients and the doctor, and immediately blocks later
requests. Reinstatement requires an administrator and does not restore ended
relationships or cancelled requests.

## Audit and notifications

Audit actions cover application submission/resubmission/decision, doctor
suspension/reinstatement, invitation create/revoke/redeem, assignment request,
accept/reject/cancel/expire/end/revoke, and doctor patient-reading/report
access. Records contain actor, action, target, and time. They do not contain
passwords, tokens, invitation secrets, DOB, age, or glucose values. Notifications
are in-app and committed with the underlying relationship/application change;
they do not control authorization. The assignment and doctor-status records
remain authoritative.
