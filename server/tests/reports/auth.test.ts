import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";

import app from "../../src/app.js";
import { JWT_SECRET, bearer, signToken } from "../helpers/auth.js";
import {
  AUTH_REQUIRED,
  EMPTY,
  PERIOD_KEYS,
  REPORTS_PATH,
  expectBadRequest,
  expectNoInternals,
  expectSuccess,
  freezeClock,
  makeActor,
  readingCalls,
  readingStore,
  reportsFor,
  restoreClock,
  seedReading,
} from "./support.js";

afterEach(restoreClock);

const NOW = "2026-12-07T10:00:00Z";
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

type Req = request.Test;

/** Every way of failing authentication the middleware must refuse. */
const badCredentials: Array<[string, (req: Req) => Req]> = [
  ["no Authorization header", (r) => r],
  ["an empty Bearer token", (r) => r.set("Authorization", "Bearer ")],
  ["a Basic scheme", (r) => r.set("Authorization", "Basic dXNlcjpwYXNz")],
  ["a malformed token", (r) => r.set("Authorization", bearer("not.a.jwt"))],
  ["an expired token", (r) => r.set("Authorization", bearer(signToken({ sub: randomUUID() }, { expiresIn: -60 })))],
  [
    "a token signed with another secret",
    (r) => r.set("Authorization", bearer(jwt.sign({ sub: randomUUID() }, "x".repeat(40)))),
  ],
  ["a token without a subject", (r) => r.set("Authorization", bearer(signToken({})))],
  ["a token whose subject is not a UUID", (r) => r.set("Authorization", bearer(signToken({ sub: "admin" })))],
  [
    "an unsigned (alg: none) token",
    (r) => r.set("Authorization", bearer(`${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: randomUUID() })}.`)),
  ],
  ["a token only in the query string", (r) => r.query({ token: signToken({ sub: randomUUID() }) })],
  ["a user id header instead of a token", (r) => r.set("X-User-Id", randomUUID())],
];

describe("authentication", () => {
  it("refuses every kind of bad credential with 401 before touching the database", async () => {
    const victim = makeActor("Victim");
    seedReading(victim, { date: "2026-12-07" });

    for (const [label, tamper] of badCredentials) {
      const res = await tamper(request(app).get(REPORTS_PATH));

      expect(res.status, label).toBe(401);
      expect(res.body, label).toMatchObject({ success: false, message: expect.any(String) });
      expect(res.body.data, label).toBeUndefined();
      expectNoInternals(res.body);
    }

    expect(Object.values(readingCalls()).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("says authentication is required when no credentials are sent", async () => {
    const res = await reportsFor().get();

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, message: AUTH_REQUIRED });
  });

  it("checks authentication before the time zone, so a bad zone cannot probe anonymously", async () => {
    const res = await reportsFor().get("Mars/Phobos");

    expect(res.status).toBe(401);
  });

  it("answers a valid token", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    expectSuccess(await reportsFor(alice.token).get());
  });
});

describe("identity comes only from the verified token", () => {
  it.each([
    ["userId", "userId"],
    ["user", "user"],
    ["id", "id"],
    ["email", "email"],
  ])("refuses a %s query parameter and reveals no data", async (_label, key) => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(bob, { date: "2026-12-07", value: 321 });

    const res = await reportsFor(alice.token).get(undefined, { [key]: bob.user.id });

    expectBadRequest(res);
    expect(JSON.stringify(res.body)).not.toContain("321");
    expect(readingCalls().aggregate).toBe(0);
  });

  it.each([
    ["from", "2026-12-01"],
    ["to", "2026-12-07"],
    ["limit", "10"],
    ["month", "2026-11"],
    ["timezone", "UTC"],
  ])("refuses the unsupported query parameter %s rather than ignoring it", async (key, value) => {
    const alice = makeActor("Alice");

    expectBadRequest(await reportsFor(alice.token).get(undefined, { [key]: value }));
  });

  it("refuses repeated and array-style query parameters", async () => {
    const alice = makeActor("Alice");

    expectBadRequest(await reportsFor(alice.token).get(undefined, { userId: ["a", "b"] }));
    expectBadRequest(await request(app).get(`${REPORTS_PATH}?a=1&a=2`).set("Authorization", bearer(alice.token)));
  });

  it("ignores identity supplied in headers", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(alice, { date: "2026-12-07", value: 100 });
    seedReading(bob, { date: "2026-12-07", value: 600 });

    const res = await request(app)
      .get(REPORTS_PATH)
      .set("Authorization", bearer(alice.token))
      .set("X-User-Id", bob.user.id)
      .set("X-Forwarded-User", bob.user.id);

    expect(res.status).toBe(200);
    expect(res.body.data.today).toMatchObject({ highest: 100, count: 1 });
  });

  it("uses a token's sub, not any other claim, to decide whose readings to summarise", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(bob, { date: "2026-12-07", value: 222 });
    const token = signToken({ sub: alice.user.id, userId: bob.user.id, id: bob.user.id, email: bob.user.email });

    const res = await reportsFor(token).get();

    expect(res.status).toBe(200);
    for (const key of PERIOD_KEYS) expect(res.body.data[key]).toMatchObject(EMPTY);
  });

  it("refuses a token forged with a guessed secret", async () => {
    const alice = makeActor("Alice");

    const res = await reportsFor(jwt.sign({ sub: alice.user.id }, `${JWT_SECRET}x`)).get();

    expect(res.status).toBe(401);
  });
});

describe("only GET exists", () => {
  it.each(["post", "put", "patch", "delete"] as const)("%s /api/reports is not a route", async (method) => {
    const alice = makeActor("Alice");

    const res = await request(app)[method](REPORTS_PATH).set("Authorization", bearer(alice.token)).send({});

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false });
    expect(readingStore.all()).toHaveLength(0);
  });

  it("has no sub-routes", async () => {
    const alice = makeActor("Alice");

    const res = await request(app).get(`${REPORTS_PATH}/today`).set("Authorization", bearer(alice.token));

    expect(res.status).toBe(404);
  });
});

describe("caching", () => {
  // Reports summarise personal health data: browsers and shared caches must not keep them.
  it("marks successful and rejected authenticated responses no-store", async () => {
    freezeClock(NOW);
    const alice = makeActor("Alice");

    const ok = await reportsFor(alice.token).get();
    const badZone = await reportsFor(alice.token).get("Mars/Phobos");
    const badQuery = await reportsFor(alice.token).get(undefined, { x: "1" });

    expect([ok.status, badZone.status, badQuery.status]).toEqual([200, 400, 400]);
    for (const res of [ok, badZone, badQuery]) expect(res.headers["cache-control"]).toBe("no-store");
  });
});
