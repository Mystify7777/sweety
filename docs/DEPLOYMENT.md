# Deploying Sweety to production

This guide takes Sweety from a clean checkout to a running production system and tells you how to check it. It is written for someone who has not seen the project before.

> **Scope.** Every command and setting below comes from this repository's
> `package.json` files, Prisma configuration, and source code. The guide is
> hosting-agnostic: it does not assume a provider, and it has **not** been
> validated on any hosting platform. Where your platform decides the details
> (routing, secrets storage, process supervision) it says so instead of guessing.
> This guide describes the current repository behavior. If the code changes,
> the code wins.

## 1. Overview

Sweety is three things that you deploy separately:

| Part | What it is | Produced by |
| --- | --- | --- |
| Web app | Static files (HTML, JS, CSS) | `npm run build -w client` into `client/dist/` |
| API | A long-running Node.js process | `npm run build -w server` into `server/dist/`, started with `npm run start -w server` |
| Database | PostgreSQL | Provisioned by you; schema applied with Prisma migrations |

The browser talks to the API under the `/api` path. There are two ways to lay
that out:

- **Same origin (simplest).** One public hostname. Your proxy or platform sends
  `/api/*` to the API process and serves `client/dist/` for everything else. Build
  the client with no `VITE_API_URL`; it calls the relative path `/api`. Browsers
  treat this as one origin, so CORS does not come into play.
- **Separate origins.** The web app and API have different hostnames, for example
  `https://app.example.com` and `https://api.example.com`. Build the client with
  `VITE_API_URL` pointing at the API, and set `CLIENT_URL` on the API to the web
  app's exact origin ([section 7](#7-cors-and-the-frontend)).

The API must be served over **HTTPS**. It does not terminate TLS itself; put it
behind a proxy or platform that does.

## 2. Requirements

- **Node.js 20.19+ or 22.12+** and npm, on the machine that builds and the machine
  that runs the API. (The project's own README states this range.)
- **PostgreSQL.** Local development uses PostgreSQL 17 (`docker-compose.yml`). The
  migration uses only standard features and no extensions.
- **HTTPS** in front of both the web app and the API.
- Something that **restarts the API process** if it exits (your platform's
  supervisor, systemd, and so on).

Do not use `docker-compose.yml` in production. It is a development convenience
with a published password (`sweety_local_dev`) and a port mapped to the host.

## 3. Configuration

### Server environment variables

The API validates its environment at startup. If anything is wrong it prints
`Invalid environment configuration:` with the offending variable and exits with a
non-zero status, so a bad configuration cannot start quietly.

| Variable | Required | Development default | Production requirement |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | Set to `production`. Only `development`, `production` and `test` are accepted; any other value (for example `staging`) stops the API from starting. |
| `PORT` | no | `5000` | The port your proxy or platform forwards to (1-65535). |
| `CLIENT_URL` | no | `http://localhost:5173` | The web app's exact public origin, for example `https://app.example.com`: no trailing slash, no path. See [section 7](#7-cors-and-the-frontend). |
| `DATABASE_URL` | **yes** | none (the README's example is the local Docker database) | A PostgreSQL URL for your production database, with its own strong password. See [section 5](#5-postgresql). |
| `JWT_SECRET` | **yes** | none (the README's example is a placeholder) | A random secret of at least 32 characters that is unique to this environment. See [section 4](#4-secrets). |

There is no other server configuration. Not configurable by environment variable:
the access token lifetime (7 days), the JSON request limit (10 kB), and the
default time zone ([section 8](#8-time-zones)).

### Client build variable

| Variable | Required | Development default | Production requirement |
| --- | --- | --- | --- |
| `VITE_API_URL` | no | unset: the app calls `/api`, and Vite's dev server proxies it to `http://localhost:5000` | Same-origin deployment: leave unset. Separate origins: the API's full URL **including `/api`**, for example `https://api.example.com/api`. It is read when you build, not when the app loads, so changing it means rebuilding. |

### Where the API reads its variables from

In order of precedence:

1. The real process environment. **Use this in production**: set variables
   through your platform's environment or secrets feature.
2. A `.env` file in the directory the API is started from (`server/` when you use
   `npm run start -w server`).
3. A `.env` file one directory up (the repository root).

A real environment variable always beats a `.env` file. `.env` files are ignored
by Git (see `.gitignore`); if you do use one on a server, keep it out of the web
root and readable only by the service account.

The Prisma command-line tool (`prisma generate`, `prisma migrate deploy`) reads
`DATABASE_URL` from the environment or from a `.env` in the directory you run it
from, which must be the repository root ([section 6](#6-build-migrate-and-run)).

### Development defaults you must not carry into production

- The local Docker database credentials from `docker-compose.yml` and the README.
- The placeholder `JWT_SECRET` from the README. The API only checks that the
  secret is at least 32 characters; it cannot tell a placeholder from a random
  value, so a copied placeholder would be accepted and would be a real
  vulnerability.
- `NODE_ENV` left unset (it then means `development`).
- `CLIENT_URL` left at `http://localhost:5173`.
- Vite's `/api` dev proxy. It only exists in `npm run dev -w client`; a built
  client has no proxy, so production routing has to be provided by you
  ([section 1](#1-overview)).

## 4. Secrets

### JWT secret

`JWT_SECRET` signs every access token (HS256). Anyone who knows it can sign in as
any user, so treat it like a database password. Generate it once per environment:

```bash
# Either of these prints 64 random characters
openssl rand -base64 48
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Rules:

- Use a different secret for each environment. Never reuse one from development.
- Store it in your platform's secret store. Do not commit it, paste it into
  tickets or chat, or put it in the client build: `VITE_*` variables are public.
- Every API instance must use the **same** value, or tokens issued by one instance
  will be rejected by another.
- **Rotating it signs everyone out.** Tokens last 7 days and there is no token
  revocation or refresh, so changing the secret is the only way to invalidate
  tokens, and users simply have to sign in again.

### Database password

Generate a long random password and prefer hex, because characters such as `/`,
`+` and `=` (from base64) must be percent-encoded inside a connection URL:

```bash
openssl rand -hex 32
```

## 5. PostgreSQL

1. **Provision** a PostgreSQL database. Use your provider's managed service or run
   your own; that choice is yours. Keep it off the public internet where you can
   (private network, or restrict access to the API's addresses).
2. **Create a role and a database it owns.** Skip this if your provider created
   them for you.

   ```sql
   CREATE ROLE sweety_app LOGIN PASSWORD '<the generated password>';
   CREATE DATABASE sweety OWNER sweety_app;
   ```

   On PostgreSQL 15 and later an ordinary role cannot create tables in the
   `public` schema unless it owns the database or has been granted `CREATE` on the
   schema. Migrations create tables, so run them as the database owner, or grant
   that privilege.
3. **Build the connection URL:**

   ```text
   postgresql://sweety_app:<password>@<host>:<port>/sweety
   ```

   If your provider requires an encrypted connection, add the parameter it
   documents (commonly `?sslmode=require`). Percent-encode any special characters
   in the password.
4. **Capacity.** Each API instance opens its own connection pool, so keep
   instances times pool size below the database's connection limit.
5. **Backups.** The database holds health data. Enable automated backups and try
   a restore before you rely on them.

The schema is applied by migrations in `prisma/migrations/` ([next section](#6-build-migrate-and-run)).
The schema includes `User` and `Reading` for the core glucose-tracking
workflow, plus `DoctorApplication`, `DoctorProfile`,
`DoctorPatientAssignment`, `PatientInvitation`, `Notification`, and
`AuditEvent` for the doctor-care workflow. `RevokedToken` stores access-token
revocations until the corresponding tokens expire. Deleting a user also cascades to their readings, doctor application/profile,
assignments, invitations, and notifications. Audit records are retained with a
null actor reference; token-revocation records expire independently.

## 6. Build, migrate, and run

Run these from the **repository root** on a build machine or CI, then deploy the
result. Set `DATABASE_URL` in the environment for the commands that need it.

### Build

```bash
npm ci
DATABASE_URL="postgresql://..." npx prisma generate
npm run verify                       # optional gate, see below
npm run build -w server              # writes server/dist/
VITE_API_URL="https://api.example.com/api" npm run build -w client   # writes client/dist/
```

Things to know:

- `npm ci` does **not** generate the database client. `npx prisma generate` must run
  before the server is built or started; without it the server build fails. The
  command needs `DATABASE_URL` to be set (to load `prisma.config.ts`) but never
  connects to the database, so a placeholder URL is enough on a build machine.
- Build with development dependencies installed (a plain `npm ci`). TypeScript,
  Vite and the Prisma CLI are dev dependencies and are needed to build and to run
  migrations.
- Run `prisma generate` on the same operating system and CPU architecture that
  will run the API, and deploy the whole build output together with
  `server/src/generated/prisma/`. The schema sets no `binaryTargets`, so a client
  generated on a different platform may not work. Confirm with the readiness check
  in [section 10](#10-production-verification-checklist).
- Always install once, at the repository root (`npm ci`). The two workspaces share
  that install, and the client's tests use a test runner that is declared only in
  `server/package.json`, so installing inside `client/` alone is not supported.
- `npm run verify` runs the client and server tests, type checks and both builds.
  The server tests use an in-memory stand-in for the database and need no
  PostgreSQL, so they do not replace trying the real thing
  ([section 10](#10-production-verification-checklist)).
  Its client build has no `VITE_API_URL`, so do not deploy that client output if
  you need one; run the client build separately as shown.

### Apply database migrations

```bash
DATABASE_URL="postgresql://..." npx prisma migrate deploy
```

- Run it from the repository root. It reads `prisma.config.ts` and applies any
  migration in `prisma/migrations/` that has not been applied. On an empty
  database that creates the whole schema.
- Run it **once per release**, before starting the new API version, not once per
  instance.
- Use `prisma migrate deploy` only. Never run `migrate dev`, `migrate reset` or
  `db push` against production; they can drop data.
- Take a backup first. Prisma does not generate rollback ("down") migrations; to
  undo a change you restore a backup or ship a corrective migration.
- `npx prisma migrate status` reports which migrations are applied.

### Run the API

```bash
NODE_ENV=production npm run start -w server      # runs node dist/index.js from server/
```

with `DATABASE_URL`, `JWT_SECRET`, `CLIENT_URL` and `PORT` set as in
[section 3](#3-configuration). On success it logs `Sweety API listening on port <PORT>`.

- The process is stateless, so you can run more than one instance behind a load
  balancer, provided they share `JWT_SECRET` and `DATABASE_URL`.
- On `SIGTERM` or `SIGINT` it stops accepting connections, closes the database
  connection, and logs `Shutting down gracefully...` then `Database connection closed.`
- Logs go to standard output and standard error. Unexpected errors are logged in
  full, so restrict who can read your logs.
- Use `GET /api/health` for liveness and `GET /api/health/ready` for readiness.
  Readiness queries the database and answers `503` when it cannot reach it.

## 7. CORS and the frontend

### Deploy the web app

`client/dist/` is a plain static site. Serve it over HTTPS from any static host or
from your proxy. The app has no client-side routing, so it needs no
"fall back to `index.html`" rule; deploy everything in `client/dist/`, including
`theme-init.js`, which sets the theme before the first paint (keep it
short-lived too, as its name has no content hash). The files in `assets/` have content hashes in their names, so they can
be cached for a long time; keep `index.html` itself short-lived so a new release
is picked up.

Other things the static host should know:

- The app loads fonts from `fonts.googleapis.com` and `fonts.gstatic.com`. If you
  add a `Content-Security-Policy` at the static host, allow those, and allow the
  API's origin in `connect-src`.
- The sign-in token and a manually selected light/dark theme are kept in the
  browser's `localStorage`, so people need browser storage enabled. Until a
  person chooses a theme, the app follows the device's current preference.

### CORS rules (separate origins)

The API allows exactly **one** browser origin, taken from `CLIENT_URL`:

- It must match the browser's origin character for character: scheme, host and
  port. `https://app.example.com` is correct. `https://app.example.com/` (trailing
  slash), `http://app.example.com`, and `https://www.app.example.com` are
  different origins and will be blocked.
- Only one value is supported, so you cannot list several origins or use `*`.
- The API replies with the configured value for every request regardless of who
  asked, and the **browser** enforces it. A request that fails with a CORS error
  in the browser console therefore usually means `CLIENT_URL` does not equal the
  page's origin.
- Credentials are allowed, the permitted methods are `GET`, `POST`, `PUT`,
  `PATCH` and `DELETE`, and the headers a browser asks to send (including
  `Authorization`, `Content-Type` and `X-Timezone`) are allowed.
- The API does not currently expose response headers with
  `Access-Control-Expose-Headers`. Cross-origin browser code cannot read the
  login limiter's `RateLimit-*` or `Retry-After` headers, though the browser
  still receives the `429` response and the headers remain visible in network
  tools.
- Changing `CLIENT_URL` needs an API restart.

With a same-origin layout none of this applies, but `CLIENT_URL` must still be a
valid URL, so set it to your public origin anyway.

## 8. Time zones

A glucose reading's date is a plain calendar day (`YYYY-MM-DD`). Three separate
things involve time zones:

1. **The server's own time zone does not matter.** Days are handled as text and
   stored in a PostgreSQL `DATE` column, so you do not need to configure the OS or
   container time zone, and changing it cannot shift a stored date.
2. **The client's time zone decides "today".** The rules "a reading cannot be in
   the future" and the report periods need to know what today's date is for the
   user. The web app sends the device's IANA zone (for example `Asia/Kolkata` or
   `America/New_York`) in the `X-Timezone` request header on authenticated
   requests. An invalid value is rejected with `400` and a message mentioning
   `IANA`. For readings, the header is only checked when a date is being set:
   creating a reading, or changing the `date` of one.
3. **The default is `Asia/Kolkata`.** If a request has no `X-Timezone` header (for
   example `curl` or another API client), "today" is the date in `Asia/Kolkata`.
   This is a constant in `server/src/modules/readings/readings.timezone.ts`
   marked in the code as a temporary assumption, not an environment variable.
   Changing it means changing the code and redeploying. Your proxy must pass the
   `X-Timezone` header through unchanged (proxies normally do).

The API needs Node.js time-zone data to evaluate IANA names; official Node.js
builds include it. The verification checklist checks it with a real request.

## 9. Operating notes

What the application does and does not do:

- **Does:** sets security headers with Helmet, hides `X-Powered-By`, limits JSON
  bodies to 10 kB, hashes passwords with bcrypt, and returns a generic message for
  unexpected errors.
- **Login throttling:** `POST /api/auth/login` limits failed credentials to five
  per source address and normalized account, and 100 per source address across
  accounts, in each 15-minute fixed window. A blocked attempt returns `429`
  with `Retry-After`; responses also include `RateLimit-Limit`,
  `RateLimit-Remaining`, and `RateLimit-Reset`. Successful logins are not
  counted, and registration is not rate limited.
- **Login-throttle limits:** counters are in process memory, reset on restart,
  and are not shared across API instances. For multi-instance deployments, add
  a shared limiter or enforce an additional limit at the proxy. Express
  `trust proxy` is not configured: behind a reverse proxy, configure it only
  for trusted proxy hops or addresses so Express `req.ip` identifies the client
  correctly. Otherwise clients may share the proxy's address budget.
- **Does not:** terminate HTTPS, verify email addresses, provide password
  reset/recovery, refresh access tokens, or apply general-purpose rate limits
  across all API routes. The authenticated `POST /api/auth/logout` endpoint
  revokes the current access token; tokens otherwise expire after 7 days. Login
  and invitation operations have the specific in-process limits described above.
  Registration is open to anyone who can reach the API. Apply additional request
  limits and access rules at your proxy or platform.
- **CSV export** is produced in the browser. It reads the readings list endpoint
  one page of 100 at a time, so one export is several API requests. Allow for that
  if you rate-limit at your proxy; there is no separate export endpoint to
  configure.
- **Reports and trend chart:** `GET /api/reports` returns date ranges and
  summaries for the current and previous calendar months, based on `X-Timezone`.
  With `?date=YYYY-MM-DD` (a real day on or after 1900-01-01 that is not in the
  future in that zone) the periods are anchored on that day instead, and the daily
  report returns that day's readings directly. Longer-period readings are fetched
  through the existing readings API; the chart is rendered in the browser.
- **Not in the repository:** any hosting, container, or CI configuration. Add what
  your platform needs outside the application code.

## 10. Production verification checklist

Work through this after the first deployment and after any change to
configuration. Replace the two host names, then run the commands from any machine.

```bash
API=https://api.example.com        # the API's public origin (same-origin layout: the site's origin)
APP=https://app.example.com        # the web app's public origin
```

**Configuration and startup**

- [ ] The API log shows `Sweety API listening on port <PORT>` and no
      `Invalid environment configuration` message.
- [ ] `NODE_ENV` is `production`. `JWT_SECRET` and the database password are
      random values from your secret store, not the README examples or anything in
      Git.

**API and database**

- [ ] Liveness answers `200`:
      `curl -i $API/api/health` returns `{"success":true,"message":"Sweety API is running."}`.
- [ ] Readiness answers `200`:
      `curl -i $API/api/health/ready` returns `"checks":{"database":"connected"}`.
      A `503` with `"database":"disconnected"` means the API cannot use the
      database: check `DATABASE_URL`, network access, TLS settings, and that
      `prisma generate` ran on this platform.
- [ ] Migrations are applied: `npx prisma migrate status` (run from the repository
      root with `DATABASE_URL` set) reports the database schema is up to date.

**Transport and headers**

- [ ] `curl -sI $API/api/health` works over `https://` and includes
      `Strict-Transport-Security` and `X-Content-Type-Options: nosniff`, and has no
      `X-Powered-By` header.
- [ ] Opening `$APP` over `http://` redirects to `https://`, or is refused.
- [ ] The database is not reachable from the public internet.

**CORS (separate origins only)**

- [ ] A browser preflight from the web app's origin succeeds:

      ```bash
      curl -si -X OPTIONS $API/api/readings \
        -H "Origin: $APP" \
        -H "Access-Control-Request-Method: POST" \
        -H "Access-Control-Request-Headers: authorization,content-type,x-timezone"
      ```

      Expect `204`, `Access-Control-Allow-Origin` equal to `$APP` exactly, and
      `x-timezone` listed in `Access-Control-Allow-Headers`.

**Application behaviour** (this creates one test account; step 7 removes it)

- [ ] Protected routes refuse anonymous requests:
      `curl -i $API/api/readings` returns `401`.
- [ ] Register and sign in with a throwaway account:

      ```bash
      EMAIL=smoke-test@example.com
      PASSWORD=$(openssl rand -hex 12)
      curl -s -X POST $API/api/auth/register -H 'Content-Type: application/json' \
        -d "{\"name\":\"Smoke Test\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"
      TOKEN=$(curl -s -X POST $API/api/auth/login -H 'Content-Type: application/json' \
        -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
        | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.token')
      curl -i $API/api/auth/me -H "Authorization: Bearer $TOKEN"      # 200 with the profile
      ```
- [ ] Time zones work (a past date avoids any ambiguity about "today"):

      ```bash
      NEW='{"date":"2025-01-01","slot":"MORNING","value":110}'
      curl -i -X POST $API/api/readings -H "Authorization: Bearer $TOKEN" \
        -H 'Content-Type: application/json' -H 'X-Timezone: America/New_York' -d "$NEW"   # 201
      curl -i -X POST $API/api/readings -H "Authorization: Bearer $TOKEN" \
        -H 'Content-Type: application/json' -H 'X-Timezone: Not/AZone' \
        -d '{"date":"2025-01-02","slot":"MORNING","value":110}'                           # 400, mentions IANA
      curl -i $API/api/readings -H "Authorization: Bearer $TOKEN"                         # 200, one reading
      ```
- [ ] In a browser at `$APP`: register or sign in, add a reading, reload the page
      and confirm you are still signed in. The browser's network tab shows requests
      going to the intended API address, with no CORS errors.
- [ ] Remove the test account and its readings (they are deleted together):

      ```sql
      DELETE FROM "User" WHERE email = 'smoke-test@example.com';
      ```

**Operations**

- [ ] Restarting or redeploying the API logs `Shutting down gracefully...`, and the
      process comes back by itself.
- [ ] Automated database backups are on, and a restore has been tried.
- [ ] You know who can read the logs and the secret store.

## 11. Updating and rolling back

1. Back up the database.
2. Build the new version ([section 6](#6-build-migrate-and-run)).
3. Run `npx prisma migrate deploy` once.
4. Start the new API and wait for `GET /api/health/ready` to answer `200`.
5. Publish the new `client/dist/`.
6. Run the relevant parts of the [checklist](#10-production-verification-checklist).

To roll back code, redeploy the previous API build and client build. That only
works if the migration was compatible with the old code; Prisma has no automatic
undo for migrations, so otherwise restore the backup or ship a corrective
migration.

## 12. Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| API exits at startup with `Invalid environment configuration` | The message names the variable. Typical causes: `JWT_SECRET` shorter than 32 characters, `NODE_ENV` not one of the three allowed values, `DATABASE_URL` or `CLIENT_URL` not a valid URL. |
| `npm run build -w server` fails right after `npm ci` | The database client was not generated. Run `DATABASE_URL=... npx prisma generate` first. |
| `prisma generate` says `Missing required environment variable: DATABASE_URL` | Set `DATABASE_URL` (any valid URL works for `generate`) or add it to a `.env` in the repository root. |
| `/api/health/ready` returns `503` | Database unreachable or credentials wrong; also check TLS parameters and that the client was generated on the production platform. |
| Browser shows a CORS error | `CLIENT_URL` is not exactly the page's origin (look for a trailing slash, `http` vs `https`, a different port or host). Compare with the preflight command in the checklist. |
| The web app gets `404` or HTML from `/api/...` | Same-origin layout: your routing does not forward `/api/*` to the API. Separate origins: the client was built without `VITE_API_URL`. Rebuild it. |
| Everyone was signed out after a deploy | `JWT_SECRET` changed, or instances use different values. |
| `400` with a message about `X-Timezone` and `IANA` | The header is not a valid IANA zone name. The web app sends the device's zone; check for a proxy or client that rewrites it. |
| `413` on a request | The JSON body exceeded 10 kB. |
| `prisma migrate deploy` cannot connect | Network path, credentials or TLS parameters in `DATABASE_URL`, as for readiness. |
