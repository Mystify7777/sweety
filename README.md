# Sweety

Sweety tracks blood glucose readings. People register, sign in, and log a reading for each of four times of day (morning, after breakfast, after lunch, after dinner).

The app also provides daily, month-to-date and previous-month reports for a
selected date (today by default) with a glucose trend chart, plus CSV export for
readings. The chart supports pointer
and keyboard selection. The interface follows the device's light/dark setting
until the user chooses a theme; that manual choice is saved in the browser.
Sign-up includes password confirmation and password visibility controls.

| Part | Location | Stack |
| --- | --- | --- |
| Web app | `client/` | React 19, TypeScript, Vite |
| API | `server/` | Node.js, Express 5, TypeScript, Prisma, Zod |
| Database | `prisma/` | PostgreSQL (schema and migrations) |

## Screenshots

<p align="center">
  <img src="screenshots/PatientDashboard.png" alt="Patient glucose readings dashboard" width="48%" />
  <img src="screenshots/GlucoseReports.png" alt="Glucose trend reports" width="48%" />
</p>
<p align="center">
  <img src="screenshots/PatientCare.png" alt="Patient doctor directory and care relationships" width="48%" />
  <img src="screenshots/AdminGovernance.png" alt="Administrator assignment governance" width="48%" />
</p>

Deploying to production? Read **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**.

## Run it with Docker Compose

Requires Docker with Compose support. From the repository root, start the full app with:

```bash
docker compose up --build
```

Open <http://localhost:5173>. Compose starts PostgreSQL, waits for it to become
healthy, applies Prisma migrations, seeds smoke-test accounts, and then starts
the API and Vite client. The API connects to PostgreSQL at `db:5432` inside the
Compose network; the database is also available to host tools at
`localhost:54330`. For direct API access, use `http://localhost:5001`; the
Compose host port is `5001` so a manually run API on `5000` can remain available.

The database uses the persistent named volume `sweety_postgres_data`. Stop the
services while keeping database data with:

```bash
docker compose down
```

To remove the database volume and all local database data too, run
`docker compose down -v`.

Compose uses a local-only fallback `JWT_SECRET` so the demo starts without
extra setup. To choose your own, set `JWT_SECRET` in the shell or repository
`.env`; environment values are passed to the container at runtime and are not
copied into the images. Do not use the Compose database credentials or fallback
JWT secret in production.

The seeded accounts share the password `SweetySmoke2026!`: patients use
`smoke.patient1@example.test` through `smoke.patient5@example.test`, doctors use
`smoke.doctor1@example.test` and `smoke.doctor2@example.test`, and the admin
uses `smoke.admin@example.test`.

## Manual development

Requires Node.js 20.19+ (or 22.12+), npm, and Docker for PostgreSQL. Run every
command from the repository root. Start only the database service, then install
dependencies and configure the local environment:

```bash
docker compose up -d db
npm install
```

Copy `.env.example` to `.env`, then replace its placeholder `JWT_SECRET`. The
database URL in the example connects to the Compose database through
`localhost:54330`:

```bash
cp .env.example .env
npx prisma migrate deploy
npx prisma generate
```

Start the API and web app in separate terminals:

```bash
npm run dev -w server       # API on http://localhost:5000
npm run dev -w client       # App on http://localhost:5173
```

Vite proxies `/api` to the API in manual development. The client has a separate
optional `client/.env.example` for `VITE_API_URL` when deploying the web app on
a different origin.

## Configuration at a glance

The API reads these environment variables at startup and refuses to start if
they are invalid. Production values, secret generation, and the client build
variable are covered in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#3-configuration).

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | none | PostgreSQL connection URL |
| `JWT_SECRET` | yes | none | Signing key for access tokens, at least 32 characters |
| `CLIENT_URL` | no | `http://localhost:5173` | The one browser origin allowed by CORS |
| `PORT` | no | `5000` | Port the API listens on |
| `NODE_ENV` | no | `development` | One of `development`, `production`, `test` |

## API overview

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health`, `GET /api/health/ready` | no | Liveness, and readiness (checks the database) |
| `POST /api/auth/register`, `POST /api/auth/login` | no | Create an account, sign in |
| `GET /api/auth/me` | token | Current user |
| `POST /api/auth/logout` | token | Revoke the current access token |
| `PATCH /api/auth/profile` | patient token | Update optional gender and date of birth |
| `/api/readings` | token | Create, list, read, update, delete readings |
| `GET /api/reports` | token | Day, month-to-date and previous-month summaries; optional `?date=YYYY-MM-DD` (not in the future) selects the day, default today |
| `/api/doctor-applications` | patient token | Apply for doctor approval |
| `/api/admin/*` | admin token | Review doctors, govern assignments, and inspect audit events |
| `/api/doctors`, `/api/doctor-assignments`, `/api/patient-invitations` | role-specific token | Doctor discovery and consent-based assignments |
| `/api/doctor/patients/:patientId/*` | active doctor token | Read-only assigned patient readings and reports |
| `/api/notifications` | token | In-app notifications |

See [Doctor, administrator, and patient profile rules](docs/DOCTOR_SYSTEM.md) for
role permissions, application review, assignment lifecycle, invitations, audit
events, and notification behavior.

Every public signup receives the `PATIENT` role. Provision the first admin with
the controlled seed command; it creates a missing admin, does nothing when the
configured email already belongs to an admin, and fails without changing an
existing patient or doctor account:

```bash
ADMIN_NAME="Sweety Admin" ADMIN_EMAIL="admin@example.com" ADMIN_PASSWORD="use-a-strong-secret" npm run seed:admin -w server
```

For local smoke testing, seed five demo patients (40 glucose readings each),
two approved doctors with three and two assigned patients respectively, and one
admin. Each patient can have only one active doctor:

```bash
npm run seed:smoke -w server
```

All seeded accounts use `SweetySmoke2026!`. Patient logins are
`smoke.patient1@example.test` through `smoke.patient5@example.test`; doctor
logins are `smoke.doctor1@example.test` and `smoke.doctor2@example.test`; the
admin login is `smoke.admin@example.test`. This fixed demo password and dataset
are for local smoke testing only.

Patient invitation codes expire after 24 hours, are single-use, and are stored
as hashes. Creation is limited to 5 per patient account per hour. Redemption
attempts are limited to 10 per normalized source IP per 15 minutes (IPv6 is
grouped by `/64`). Both fixed-window limits use bounded in-process memory, reset
on restart, and are not shared between API instances. These limits are fixed
policy values rather than environment overrides. The expiry is configurable
with `PATIENT_INVITATION_EXPIRY_HOURS`. Rejected doctor application
resubmission and rejected assignment retry cooldowns default to 7 days and are
configurable with `DOCTOR_APPLICATION_RETRY_DAYS` and
`ASSIGNMENT_RETRY_COOLDOWN_DAYS`. Pending assignment requests expire after 30
days. In-process rate limits reset on API restart and are not shared between
multiple API instances.

Repeated failed sign-in attempts are throttled on `POST /api/auth/login`:
five failures per source address and account, or 100 per source address across
accounts, within a 15-minute window. Counters are held in process memory; see
[deployment notes](docs/DEPLOYMENT.md#9-operating-notes) before running multiple
API instances or placing the API behind a proxy.

Authenticated requests send `Authorization: Bearer <token>`. The web app also
sends the device's time zone in `X-Timezone`; see
[Time zones](docs/DEPLOYMENT.md#8-time-zones).

## Checks

```bash
npm run verify              # tests, typecheck and build for both workspaces
```

The server unit/API tests use an in-memory stand-in for Prisma, so they need no
database. For the PostgreSQL integration and concurrency tests, configure
`DATABASE_URL` and run:

```bash
npm run test:postgres -w server
```

The runner creates an isolated temporary schema and drops it when finished; use
a test database account allowed to create and drop schemas. Install dependencies
once at the repository root (`npm install` or `npm ci`); the client's test
runner comes from that shared install.

## Good to know

- **Glucose range:** 40-600 mg/dL, whole numbers. Dates cannot be in the future.
- **Sessions:** the access token lasts 7 days and is kept in the browser's
  `localStorage`. The theme follows the operating system until the user picks
  light or dark mode; that choice is also saved in `localStorage`.
- **CSV export:** the readings page exports the readings that match the current
  filters to a CSV file. The export is built in the browser by reading the
  readings API page by page (100 per request); there is no server export endpoint.
- **Fonts:** Manrope and IBM Plex Mono load from Google Fonts; offline, the app
  falls back to system fonts.

## Notes and future improvements

The following items are intentionally outside the current MVP scope. They are
possible next steps, not requirements for running the application as documented.

- **Account lifecycle:** add email verification and password-reset/recovery
  flows, with delivery-provider integration and abuse protections.
- **Doctor credential verification:** support secure document uploads, including
  storage, access controls, retention, and deletion policies.
- **Care for minors:** define age-based access rules and a guardian/consent
  workflow before supporting doctor relationships for users under 18.
- **Multi-instance rate limiting:** move login and invitation throttles from
  process-local memory to a shared store, and configure trusted proxy handling
  before running multiple API instances behind a reverse proxy.
- **Production validation:** add automated CI and run PostgreSQL integration
  and concurrency tests against a real database. The deployment guide is
  provider-agnostic and has not yet been validated on a hosting platform.
- **Doctor request recovery:** preserve a successful request's pending state
  when the subsequent assignments refresh fails, so a stale list does not
  invite a duplicate request.
- **Notification interactions:** guard against stale overlapping notification
  requests, support closing the popover with Escape, and restore focus to its
  trigger when it closes.
- **Theme polish:** verify the circular theme reveal in real browsers, strengthen
  reduced-motion tests to assert that reveal layers are not created, and
  centralize duplicated theme tokens.
