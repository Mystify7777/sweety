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

Deploying to production? Read **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**.

## Run it locally

Requires Node.js 20.19+ (or 22.12+), npm, and Docker (for PostgreSQL). Run every command from the repository root.

```bash
npm install
docker compose up -d        # PostgreSQL on localhost:54330 (development only)
```

Create a `.env` file in the repository root. These values match
`docker-compose.yml` and are **for local development only**:

```env
DATABASE_URL=postgresql://sweety_user:sweety_local_dev@localhost:54330/sweety
JWT_SECRET=replace-with-a-random-string-of-at-least-32-characters
# Optional (defaults shown)
# PORT=5000
# CLIENT_URL=http://localhost:5173
```

Set up the database, then start both apps in separate terminals:

```bash
npx prisma migrate deploy
npx prisma generate

npm run dev -w server       # API on http://localhost:5000
npm run dev -w client       # App on http://localhost:5173
```

Open <http://localhost:5173>. In development Vite proxies `/api` to the API, so no CORS setup is needed. If you change the API `PORT`, update the proxy in `client/vite.config.ts`.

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
| `/api/readings` | token | Create, list, read, update, delete readings |
| `GET /api/reports` | token | Day, month-to-date and previous-month summaries; optional `?date=YYYY-MM-DD` (not in the future) selects the day, default today |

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

The server tests use an in-memory stand-in for Prisma, so they need no database.
They do not replace testing against a real PostgreSQL instance. Install
dependencies once at the repository root (`npm install` or `npm ci`); the client's
test runner comes from that shared install.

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
