import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect } from "vitest";

import app from "../../src/app.js";
import { bearer, expectErrorEnvelope, seedUser, signToken } from "../helpers/auth.js";
import { readingStore, userStore, type StoredUser } from "../helpers/fake-prisma.js";
import type { Slot, StoredReading as Row } from "../helpers/fake-readings.js";

export { expectErrorEnvelope, readingStore, signToken, userStore };
export { SLOTS } from "../helpers/fake-readings.js";
export type { Row, Slot };

// ===========================================================================
// CONTRACT (Agent 1's Readings API implementation is authoritative)
//
//  All five endpoints require a Bearer token and answer with
//  `{ success, message, data }` (errors: `{ success: false, message }`).
//
//    POST   /api/readings       { date, slot, value }              -> 201 data.reading
//    GET    /api/readings       ?from&to&slot&limit&offset         -> 200 data.readings + data.pagination
//    GET    /api/readings/:id                                      -> 200 data.reading
//    PATCH  /api/readings/:id   at least one of date, slot, value  -> 200 data.reading
//    DELETE /api/readings/:id                                      -> 200 data { id }
//
//  - Bodies and queries are strict: unknown keys are a 400, never ignored.
//  - A reading is { id, date, slot, value, createdAt, updatedAt }; `date` is a
//    plain "YYYY-MM-DD" string and the owner is never included.
//  - date: strictly YYYY-MM-DD, 1900-01-01 or later, and not in the future.
//    Timestamps of any kind are a 400. "Today" is the date in the zone named
//    by the X-Timezone header (IANA), default Asia/Kolkata; an invalid header
//    is a 400. The zone is evaluated only on create and on a PATCH that
//    changes `date`.
//  - value: integer from 40 to 600 inclusive. slot: MORNING, AFTER_BREAKFAST,
//    AFTER_LUNCH or AFTER_DINNER.
//  - Ownership is part of every query: another user's reading is
//    indistinguishable from a missing one (404). An unknown or malformed :id
//    is 404 / 400 respectively.
//  - Duplicate (user, date, slot) is 409, on create and on update.
//  - Valid token whose user no longer exists: create 401, list 200 (empty),
//    get/update/delete 404.
//  - Every authenticated response carries `Cache-Control: no-store`.
//  - List: newest date first, then the later slot of a day first; defaults
//    limit 50 (1..100) and offset 0 (0..100000).
//
// The contract lives here and in the constants below; the test files contain
// no hard-coded paths or response shapes.
// ===========================================================================

export const READINGS_PATH = "/api/readings";

/** Inclusive bounds accepted for `value`. */
export const VALUE_LIMITS = { min: 40, max: 600 } as const;

export const TIME_ZONE = {
  header: "X-Timezone",
  default: "Asia/Kolkata",
  futureMessage: "Date must not be in the future.",
  invalidMessagePart: "IANA",
} as const;

export const AUTH_REQUIRED = "Authentication required.";
export const LIST_LIMITS = { default: 50, max: 100, maxOffset: 100_000 } as const;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A past, unambiguous calendar day (no month/year edge, no DST change). */
export const SAMPLE_DATE = "2025-03-01";

export function validReading(overrides: Record<string, unknown> = {}) {
  return { date: SAMPLE_DATE, slot: "MORNING", value: 120, ...overrides };
}

export interface Actor {
  user: StoredUser;
  token: string;
  api: ReturnType<typeof apiFor>;
}

let actorCounter = 0;

export function makeActor(name = "Actor", role: StoredUser["role"] = "PATIENT"): Actor {
  actorCounter += 1;
  const user = seedUser({
    name,
    email: `${name.toLowerCase().replace(/\W+/g, "-")}-${actorCounter}@example.com`,
    role,
  });
  const token = signToken({ sub: user.id });
  return { user, token, api: apiFor(token) };
}

/** Insert a reading owned by `actor` directly into the fake database. */
export function seedReading(
  actor: Pick<Actor, "user">,
  overrides: Partial<{ date: string; slot: Slot; value: number; id: string }> = {},
): Row {
  return readingStore.insert({
    userId: actor.user.id,
    date: overrides.date ?? SAMPLE_DATE,
    slot: overrides.slot ?? "MORNING",
    value: overrides.value ?? 120,
    ...(overrides.id ? { id: overrides.id } : {}),
  });
}

/** Delete an account the way PostgreSQL does: its readings go with it (ON DELETE CASCADE). */
export function deleteAccount(actor: Pick<Actor, "user">) {
  userStore.remove(actor.user.id);
  for (const row of readingStore.forUser(actor.user.id)) readingStore.remove(row.id);
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export function apiFor(token?: string) {
  const authed = <T extends request.Test>(req: T): T =>
    token === undefined ? req : (req.set("Authorization", bearer(token)) as T);
  const withZone = <T extends request.Test>(req: T, timeZone?: string): T =>
    timeZone === undefined ? req : (req.set(TIME_ZONE.header, timeZone) as T);

  const idPath = (id: string) => `${READINGS_PATH}/${encodeURIComponent(id)}`;

  return {
    create: (body?: unknown, timeZone?: string) =>
      withZone(authed(request(app).post(READINGS_PATH)), timeZone).send(body as object),
    list: (query: Record<string, string | number> = {}) =>
      authed(request(app).get(READINGS_PATH)).query(query),
    get: (id: string) => authed(request(app).get(idPath(id))),
    update: (id: string, body?: unknown, timeZone?: string) =>
      withZone(authed(request(app).patch(idPath(id))), timeZone).send(body as object),
    remove: (id: string) => authed(request(app).delete(idPath(id))),
    /** Escape hatch for malformed requests (raw bodies, odd paths and headers). */
    raw: () => ({
      post: (path = READINGS_PATH) => authed(request(app).post(path)),
      patch: (path: string) => authed(request(app).patch(path)),
      get: (path: string) => authed(request(app).get(path)),
      delete: (path: string) => authed(request(app).delete(path)),
    }),
  };
}

// ---------------------------------------------------------------------------
// Reading the response
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;
type Body = { data?: unknown };

export function readingFrom(body: Body): Json {
  const reading = ((body.data ?? {}) as Json).reading;
  expect(reading, `no data.reading in ${JSON.stringify(body)}`).toBeTypeOf("object");
  return reading as Json;
}

export function readingsFrom(body: Body): Json[] {
  const readings = ((body.data ?? {}) as Json).readings;
  expect(Array.isArray(readings), `no data.readings array in ${JSON.stringify(body)}`).toBe(true);
  return readings as Json[];
}

export function paginationFrom(body: Body): Json {
  const pagination = ((body.data ?? {}) as Json).pagination;
  expect(pagination, `no data.pagination in ${JSON.stringify(body)}`).toBeTypeOf("object");
  return pagination as Json;
}

/** The calendar day of a response's `date`, which must be a plain YYYY-MM-DD. */
export function dateOf(reading: Json): string {
  expect(reading.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  return reading.date as string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A reading in a response has exactly the public fields and nothing else (no owner). */
export function expectPublicReading(reading: Json) {
  expect(Object.keys(reading).sort()).toEqual(["createdAt", "date", "id", "slot", "updatedAt", "value"]);
  expect(reading.id).toMatch(UUID_PATTERN);
  dateOf(reading);
  expect(Number.isNaN(Date.parse(String(reading.createdAt)))).toBe(false);
  expect(Number.isNaN(Date.parse(String(reading.updatedAt)))).toBe(false);
}

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

type Res = { status: number; body: unknown };

export function expectSuccess(res: Res, status = 200) {
  expect(res.status).toBe(status);
  expect(res.body).toMatchObject({ success: true, message: expect.any(String) });
}

/** A rejected request: exactly 400, the error envelope, and no data. */
export function expectBadRequest(res: Res) {
  expect(res.status).toBe(400);
  expectErrorEnvelope(res.body);
  expect((res.body as { data?: unknown }).data).toBeUndefined();
}

/** A record that is absent (or not yours) must produce this and nothing else. */
export function expectNotFound(res: Res) {
  expect(res.status).toBe(404);
  expectErrorEnvelope(res.body);
  expect((res.body as { data?: unknown }).data).toBeUndefined();
}

/** Replace UUIDs so two 404s for different ids can be compared. */
const normalize = (body: unknown) =>
  JSON.stringify(body).replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    "<id>",
  );

/**
 * Cross-user access must be indistinguishable from "does not exist": same
 * status and same body (ignoring the ids echoed back), so neither status code
 * nor wording reveals that someone else owns the record.
 */
export function expectIndistinguishable(actual: Res, missing: Res) {
  expect(actual.status).toBe(missing.status);
  expect(normalize(actual.body)).toBe(normalize(missing.body));
}

/** No stack traces, Prisma codes, SQL, or driver detail may reach a client. */
export function expectNoInternals(body: unknown) {
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/P20\d\d/);
  expect(text).not.toMatch(/prisma/i);
  expect(text).not.toMatch(/unique constraint/i);
  expect(text).not.toMatch(/postgres(ql)?:\/\//i);
  expect(text).not.toMatch(/node_modules|\.ts:\d+|\bat .+\(.+:\d+:\d+\)/);
  expect(text).not.toMatch(/"stack"/);
  expect(text.toLowerCase()).not.toContain("passwordhash");
}

export function expectNoServerError(res: { status: number }, label = "") {
  expect(res.status, `unexpected ${res.status} ${label}`).toBeLessThan(500);
}

/** Every unique-slot invariant of the database must hold at all times. */
export function expectSlotsUnique() {
  const keys = readingStore.all().map((r) => `${r.userId}|${r.date.toISOString()}|${r.slot}`);
  expect(new Set(keys).size).toBe(keys.length);
}

export const randomId = () => randomUUID();

/** Statuses of settled responses, sorted, for "exactly one wins" checks. */
export const statuses = (responses: Array<{ status: number }>) =>
  responses.map((r) => r.status).sort((a, b) => a - b);

// ---------------------------------------------------------------------------
// Calendar helpers (UTC-only arithmetic; never local getters)
// ---------------------------------------------------------------------------

/** Calendar date (`YYYY-MM-DD`) in an IANA zone at `now`. Independent of production code. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDays(isoDay: string, days: number): string {
  const d = new Date(`${isoDay}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Runs `run` with "today" in `timeZone`, retrying (with a clean readings
 * table) if that zone's date rolls over mid-test, so a run that straddles
 * local midnight cannot flake. Assert on the returned value afterwards.
 */
export async function stableDay<T>(timeZone: string, run: (today: string) => Promise<T>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    readingStore.clear();
    const today = todayIn(timeZone);
    const result = await run(today);
    if (todayIn(timeZone) === today) return { today, result };
  }
  throw new Error(`The date in ${timeZone} kept changing during the test.`);
}
