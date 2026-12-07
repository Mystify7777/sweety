# Sweety

Track blood glucose readings. Register, sign in, and log readings for four
times of day (morning, after breakfast, after lunch, after dinner).

- **client/** – React + TypeScript + Vite
- **server/** – Express 5 + TypeScript + Prisma + PostgreSQL
- **prisma/** – schema and migrations

## Run it locally

Requires Node.js 20.19+ (or 22.12+) and Docker (for PostgreSQL). Run everything from the
repository root.

```bash
npm install
docker compose up -d        # PostgreSQL on localhost:54330
```

Create a `.env` file in the repository root:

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

Open http://localhost:5173. In development Vite proxies `/api` to the API, so
no CORS setup is needed. If you change the API `PORT`, update the proxy in
`client/vite.config.ts`.

## Checks

```bash
npm run verify              # tests, typecheck and build for both workspaces
```

## Good to know

- **Glucose range:** 40–600 mg/dL, whole numbers. Dates cannot be in the future.
- **Time zone:** the app sends your device's time zone (`X-Timezone`) so "today"
  is correct for you. Without it the API assumes `Asia/Kolkata`.
- **Sessions:** the token lasts 7 days and is kept in `localStorage`. The app
  needs browser storage enabled to keep you signed in.
- **Deploying the client separately:** set `VITE_API_URL` (see
  `client/.env.example`) and allow the client's origin with `CLIENT_URL` on the
  API.
- **Fonts:** Manrope and IBM Plex Mono load from Google Fonts. Offline, the app
  falls back to system fonts.
