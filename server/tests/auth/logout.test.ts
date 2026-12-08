import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import app from "../../src/app.js";
import { purgeExpiredRevocations } from "../../src/lib/auth/revocation.js";
import { loginRateLimiter } from "../../src/middleware/login-rate-limit.middleware.js";
import {
  JWT_SECRET,
  VALID_PASSWORD,
  bearer,
  expectErrorEnvelope,
  seedUser,
  signToken,
  validRegistration,
} from "../helpers/auth.js";
import { fakePrisma, readingStore, revokedTokenStore } from "../helpers/fake-prisma.js";
import { makeKnownRequestError } from "../helpers/fake-readings.js";

/**
 * Logout revokes the one token it was called with. These tests use real tokens
 * from the real login route and check, end to end, that a revoked token is
 * refused everywhere while every other session carries on.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const INVALID_MESSAGE = "Invalid or expired access token.";

beforeEach(() => {
  loginRateLimiter.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

const signIn = async (email: string, password = VALID_PASSWORD) => {
  const res = await request(app).post("/api/auth/login").send({ email, password });
  expect(res.status, "login").toBe(200);
  return res.body.data.token as string;
};

/** A user, with one reading, and a freshly issued token. */
async function arrange(email = "asha@example.com") {
  const user = seedUser({ email });
  const token = await signIn(email);
  const reading = readingStore.insert({ userId: user.id, date: "2025-03-01", slot: "MORNING", value: 120 });
  return { user, token, reading };
}

const logout = (token?: string) => {
  const req = request(app).post("/api/auth/logout");
  return token === undefined ? req : req.set("Authorization", bearer(token));
};
const me = (token: string) => request(app).get("/api/auth/me").set("Authorization", bearer(token));
const claims = (token: string) => jwt.decode(token) as jwt.JwtPayload;

describe("POST /api/auth/logout", () => {
  describe("revoking the token", () => {
    it("answers 200 in the standard envelope, and the token stops working", async () => {
      const { token } = await arrange();
      expect((await me(token)).status).toBe(200);

      const res = await logout(token);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, message: "Logout successful.", data: null });
      expect(res.headers["cache-control"]).toBe("no-store");
      const after = await me(token);
      expect(after.status).toBe(401);
      expect(after.body).toEqual({ success: false, message: INVALID_MESSAGE });
    });

    it("stores the token's identity and the moment it would have expired", async () => {
      const { token } = await arrange();
      const { jti, exp } = claims(token);

      await logout(token);

      expect(revokedTokenStore.all()).toEqual([
        { tokenId: `jti:${jti}`, expiresAt: new Date((exp as number) * 1000), createdAt: expect.any(Date) },
      ]);
    });

    it("lets the user sign in again afterwards, with a token that works", async () => {
      const { user, token } = await arrange();
      await logout(token);

      const fresh = await signIn(user.email);

      expect(fresh).not.toBe(token);
      expect((await me(fresh)).status).toBe(200);
      expect((await me(token)).status).toBe(401);
    });

    it("leaves the user's data alone", async () => {
      const { token, reading } = await arrange();
      const before = readingStore.snapshot();

      await logout(token);

      expect(readingStore.snapshot()).toBe(before);
      expect(readingStore.byId(reading.id)).toBeDefined();
    });

    it("is not available as a GET", async () => {
      const { token } = await arrange();

      const res = await request(app).get("/api/auth/logout").set("Authorization", bearer(token));

      expect(res.status).toBe(404);
      expect(revokedTokenStore.size).toBe(0);
    });
  });

  describe("authentication", () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const bad: Array<[string, (r: request.Test) => request.Test]> = [
      ["no Authorization header", (r) => r],
      ["an empty Bearer token", (r) => r.set("Authorization", "Bearer ")],
      ["a Basic scheme", (r) => r.set("Authorization", "Basic dXNlcjpwYXNz")],
      ["a malformed token", (r) => r.set("Authorization", bearer("not.a.jwt"))],
      ["an expired token", (r) => r.set("Authorization", bearer(signToken({ sub: randomUUID() }, { expiresIn: -60 })))],
      ["a token signed with another secret", (r) => r.set("Authorization", bearer(signToken({ sub: randomUUID() }, {}, "z".repeat(40))))],
      ["a token without a subject", (r) => r.set("Authorization", bearer(signToken({})))],
      ["a token whose subject is not a UUID", (r) => r.set("Authorization", bearer(signToken({ sub: "admin" })))],
      ["an unsigned (alg: none) token", (r) => r.set("Authorization", bearer(`${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: randomUUID() })}.`))],
      ["a token only in the query string", (r) => r.query({ token: signToken({ sub: randomUUID() }) })],
    ];

    it("refuses every kind of bad credential with 401 and stores nothing", async () => {
      for (const [label, tamper] of bad) {
        const res = await tamper(request(app).post("/api/auth/logout"));

        expect(res.status, label).toBe(401);
        expectErrorEnvelope(res.body);
      }
      expect(revokedTokenStore.size).toBe(0);
    });

    it("never touches the revocation table for a token that fails verification", async () => {
      for (const [, tamper] of bad) await tamper(request(app).post("/api/auth/logout"));

      expect(fakePrisma.revokedToken.findUnique).not.toHaveBeenCalled();
      expect(fakePrisma.revokedToken.create).not.toHaveBeenCalled();
    });

    it("refuses an expired token and stores nothing", async () => {
      const user = seedUser();
      const expired = signToken({ sub: user.id }, { expiresIn: -60, jwtid: randomUUID() });

      const res = await logout(expired);

      expect(res.status).toBe(401);
      expect(revokedTokenStore.size).toBe(0);
    });
  });

  describe("only the presented token is revoked", () => {
    it("ignores a token or identity named in the body or query string", async () => {
      const mine = await arrange("mine@example.com");
      const theirs = await arrange("theirs@example.com");

      const res = await request(app)
        .post(`/api/auth/logout?token=${theirs.token}&tokenId=jti:${claims(theirs.token).jti}`)
        .set("Authorization", bearer(mine.token))
        .send({ token: theirs.token, tokenId: `jti:${claims(theirs.token).jti}`, userId: theirs.user.id });

      expect(res.status).toBe(200);
      expect((await me(theirs.token)).status).toBe(200);
      expect((await me(mine.token)).status).toBe(401);
      expect(revokedTokenStore.all().map((r) => r.tokenId)).toEqual([`jti:${claims(mine.token).jti}`]);
    });

    it("leaves the same user's other sessions working", async () => {
      const { user, token: phone, reading } = await arrange();
      const laptop = await signIn(user.email);
      const tablet = await signIn(user.email);

      await logout(phone);

      expect((await me(phone)).status).toBe(401);
      for (const [device, token] of [["laptop", laptop], ["tablet", tablet]] as const) {
        expect((await me(token)).status, device).toBe(200);
        const readings = await request(app).get("/api/readings").set("Authorization", bearer(token));
        expect(readings.status, device).toBe(200);
        expect(readings.body.data.readings.map((r: { id: string }) => r.id)).toEqual([reading.id]);
        expect((await request(app).get("/api/reports").set("Authorization", bearer(token))).status, device).toBe(200);
      }
    });

    it("keeps two logins made in the same second apart", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
      const user = seedUser({ email: "asha@example.com" });
      const first = await signIn(user.email);
      const second = await signIn(user.email);
      // Same user, same second: without a jti these would be the same token.
      expect(first).not.toBe(second);

      await logout(first);

      expect((await me(first)).status).toBe(401);
      expect((await me(second)).status).toBe(200);
    });

    it("leaves other users' sessions alone", async () => {
      const asha = await arrange("asha@example.com");
      const ravi = await arrange("ravi@example.com");

      await logout(asha.token);

      expect((await me(ravi.token)).status).toBe(200);
    });

    it("lets the same user log out of each session separately", async () => {
      const { user, token: a } = await arrange();
      const b = await signIn(user.email);

      expect((await logout(a)).status).toBe(200);
      expect((await logout(b)).status).toBe(200);

      expect([(await me(a)).status, (await me(b)).status]).toEqual([401, 401]);
      expect(revokedTokenStore.size).toBe(2);
    });
  });

  describe("logging out again", () => {
    it("is refused with 401 the second time, like any use of a revoked token", async () => {
      const { token } = await arrange();
      await logout(token);
      const stored = revokedTokenStore.all();

      const again = await logout(token);

      expect(again.status).toBe(401);
      expect(again.body).toEqual({ success: false, message: INVALID_MESSAGE });
      expect(revokedTokenStore.all()).toEqual(stored); // unchanged: still one row, same expiry
    });

    it("never fails or grows the table however often it is repeated", async () => {
      const { token } = await arrange();
      await logout(token);

      for (let i = 0; i < 8; i++) expect((await logout(token)).status).toBe(401);

      expect(revokedTokenStore.size).toBe(1);
    });

    it("succeeds for both of two simultaneous logouts, or answers the later one 401, and revokes once", async () => {
      const { token } = await arrange();

      const [a, b] = await Promise.all([logout(token), logout(token)]);

      const statuses = [a.status, b.status].sort();
      expect(statuses.every((s) => s === 200 || s === 401)).toBe(true);
      expect(statuses).toContain(200);
      expect(revokedTokenStore.size).toBe(1);
      expect((await me(token)).status).toBe(401);
    });

    it("answers 200, not 500, if the token was revoked by a logout that finished a moment earlier", async () => {
      const { token } = await arrange();
      // The check said "not revoked", but a simultaneous logout wins the insert.
      revokedTokenStore.failNext("create", await makeKnownRequestError("P2002", "Unique constraint failed", { target: ["tokenId"] }));

      const res = await logout(token);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, message: "Logout successful.", data: null });
    });
  });

  describe("storage lifecycle", () => {
    it("removes revocations of tokens that have already expired, and keeps the live ones", async () => {
      const { token } = await arrange();
      revokedTokenStore.insert("jti:long-expired", new Date(Date.now() - 3 * DAY_MS));
      revokedTokenStore.insert("jti:still-valid-elsewhere", new Date(Date.now() + 2 * DAY_MS));

      await logout(token);

      expect(revokedTokenStore.all().map((r) => r.tokenId).sort()).toEqual(
        ["jti:still-valid-elsewhere", `jti:${claims(token).jti}`].sort(),
      );
    });

    it("does not let a failed clean-up fail a logout that has taken effect", async () => {
      const { token } = await arrange();
      revokedTokenStore.failNext("deleteMany", new Error("db hiccup"));

      const res = await logout(token);

      expect(res.status).toBe(200);
      expect((await me(token)).status).toBe(401);
    });

    it("holds a revocation exactly as long as the token could still be used", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const t0 = new Date("2026-06-01T09:00:00Z");
      vi.setSystemTime(t0);
      const user = seedUser();
      const token = await signIn(user.email);
      await logout(token);
      const expiry = claims(token).exp as number;
      expect(revokedTokenStore.all()[0]?.expiresAt).toEqual(new Date(expiry * 1000));

      // One second before the token would expire: still refused, row still needed.
      vi.setSystemTime(new Date(expiry * 1000 - 1000));
      expect(await purgeExpiredRevocations()).toBe(0);
      expect(revokedTokenStore.size).toBe(1);
      expect((await me(token)).status).toBe(401);

      // The moment it expires: refused by its own expiry, and the row can go.
      vi.setSystemTime(new Date(expiry * 1000));
      expect((await me(token)).status).toBe(401);
      expect(await purgeExpiredRevocations()).toBe(1);
      expect(revokedTokenStore.size).toBe(0);

      // Gone from storage, yet the token is still unusable.
      const after = await me(token);
      expect(after.status).toBe(401);
      expect(after.body).toEqual({ success: false, message: INVALID_MESSAGE });
    });

    it("does not accumulate rows across many sessions that each expire", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const user = seedUser();
      let day = new Date("2026-01-01T09:00:00Z");

      for (let i = 0; i < 6; i++) {
        vi.setSystemTime(day);
        await logout(await signIn(user.email));
        day = new Date(day.getTime() + 8 * DAY_MS); // each token has expired by the next round
      }

      // Each logout cleared the previous one, so only the latest remains.
      expect(revokedTokenStore.size).toBe(1);
    });
  });

  describe("failures", () => {
    it("answers a generic 500 if the revocation cannot be stored, and the token is NOT revoked", async () => {
      const { token } = await arrange();
      revokedTokenStore.failNext("create", new Error("connect ECONNREFUSED postgresql://admin:hunter2@db:5432/sweety"));

      const res = await logout(token);

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ success: false, message: "Internal server error." });
      expect(JSON.stringify(res.body)).not.toContain("hunter2");
      // The client is told it did not work, so it can retry; nothing was half-done.
      expect(revokedTokenStore.size).toBe(0);
      expect((await me(token)).status).toBe(200);
    });
  });
});

describe("a revoked token", () => {
  /** Every protected endpoint, called with the given token. */
  const endpoints = (readingId: string): Array<[string, (token: string) => request.Test]> => [
    ["GET /api/auth/me", (t) => request(app).get("/api/auth/me").set("Authorization", bearer(t))],
    ["POST /api/auth/logout", (t) => logout(t)],
    ["GET /api/readings", (t) => request(app).get("/api/readings").set("Authorization", bearer(t))],
    ["POST /api/readings", (t) => request(app).post("/api/readings").set("Authorization", bearer(t)).send({ date: "2025-04-01", slot: "AFTER_LUNCH", value: 150 })],
    ["GET /api/readings/:id", (t) => request(app).get(`/api/readings/${readingId}`).set("Authorization", bearer(t))],
    ["PATCH /api/readings/:id", (t) => request(app).patch(`/api/readings/${readingId}`).set("Authorization", bearer(t)).send({ value: 199 })],
    ["DELETE /api/readings/:id", (t) => request(app).delete(`/api/readings/${readingId}`).set("Authorization", bearer(t))],
    ["GET /api/reports", (t) => request(app).get("/api/reports").set("Authorization", bearer(t))],
  ];

  it("is refused by every protected endpoint, with no side effects", async () => {
    const { token, reading } = await arrange();
    await logout(token);
    const before = readingStore.snapshot();

    for (const [name, call] of endpoints(reading.id)) {
      const res = await call(token);

      expect(res.status, name).toBe(401);
      expect(res.body, name).toEqual({ success: false, message: INVALID_MESSAGE });
      expect(res.headers["www-authenticate"], name).toMatch(/^Bearer/);
    }
    expect(readingStore.snapshot()).toBe(before); // nothing created, changed or deleted
  });

  it("never reaches the data layer", async () => {
    const { token, reading } = await arrange();
    await logout(token);
    for (const fn of Object.values(fakePrisma.reading)) (fn as { mockClear(): void }).mockClear();

    for (const [, call] of endpoints(reading.id)) await call(token);

    for (const [name, fn] of Object.entries(fakePrisma.reading)) {
      expect((fn as { mock: { calls: unknown[] } }).mock.calls.length, name).toBe(0);
    }
  });

  it("is indistinguishable from an expired token", async () => {
    const { user, token } = await arrange();
    await logout(token);
    const expired = signToken({ sub: user.id }, { expiresIn: -60, jwtid: randomUUID() });

    const revokedRes = await me(token);
    const expiredRes = await me(expired);

    expect(revokedRes.status).toBe(expiredRes.status);
    expect(revokedRes.body).toEqual(expiredRes.body);
    expect(revokedRes.headers["www-authenticate"]).toBe(expiredRes.headers["www-authenticate"]);
  });

  it("cannot be revived by re-spelling its signature", async () => {
    const { token } = await arrange();
    await logout(token);
    const [header, payload, signature] = token.split(".") as [string, string, string];
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = alphabet.indexOf(signature.at(-1) as string);
    // The last character holds 4 data bits and 2 unused ones: the siblings
    // decode to the very same signature bytes.
    const variants = [0, 1, 2, 3]
      .map((low) => alphabet[(last & ~3) | low] as string)
      .map((c) => `${header}.${payload}.${signature.slice(0, -1)}${c}`);

    for (const variant of variants) {
      expect((await me(variant)).status).toBe(401);
    }
  });

  it("does not stop a differently-signed token for the same user from being refused for its own reasons", async () => {
    const { user, token } = await arrange();
    await logout(token);
    const forged = jwt.sign({ sub: user.id, jti: claims(token).jti }, `${JWT_SECRET}x`, { algorithm: "HS256", expiresIn: "1h" });

    expect((await me(forged)).status).toBe(401);
  });
});

describe("tokens issued before logout existed", () => {
  it("keep working until they are logged out", async () => {
    const user = seedUser();
    const legacy = signToken({ sub: user.id }); // no jti, as every token was before

    expect(claims(legacy).jti).toBeUndefined();
    expect((await me(legacy)).status).toBe(200);
  });

  it("can be revoked, and only that one", async () => {
    const user = seedUser();
    const a = signToken({ sub: user.id, iat: Math.floor(Date.now() / 1000) - 60 });
    const b = signToken({ sub: user.id });

    const res = await logout(a);

    expect(res.status).toBe(200);
    expect(revokedTokenStore.all()[0]?.tokenId).toMatch(/^sig:[0-9a-f]{64}$/);
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(200);
  });

  it("are refused on a second logout too", async () => {
    const user = seedUser();
    const legacy = signToken({ sub: user.id });
    await logout(legacy);

    expect((await logout(legacy)).status).toBe(401);
    expect(revokedTokenStore.size).toBe(1);
  });
});

describe("when the revocation list cannot be read", () => {
  it("fails the request instead of letting a possibly revoked token in", async () => {
    const { token, reading } = await arrange();
    const secret = "connect ECONNREFUSED postgresql://admin:hunter2@db:5432/sweety";

    for (const [name, call] of [
      ["GET /api/auth/me", () => me(token)],
      ["GET /api/readings", () => request(app).get("/api/readings").set("Authorization", bearer(token))],
      ["DELETE /api/readings/:id", () => request(app).delete(`/api/readings/${reading.id}`).set("Authorization", bearer(token))],
      ["GET /api/reports", () => request(app).get("/api/reports").set("Authorization", bearer(token))],
    ] as const) {
      revokedTokenStore.failNext("findUnique", new Error(secret));
      for (const fn of Object.values(fakePrisma.reading)) (fn as { mockClear(): void }).mockClear();

      const res = await call();

      expect(res.status, name).toBe(500);
      expect(res.body, name).toEqual({ success: false, message: "Internal server error." });
      expect(JSON.stringify(res.body)).not.toContain("hunter2");
      for (const [op, fn] of Object.entries(fakePrisma.reading)) {
        expect((fn as { mock: { calls: unknown[] } }).mock.calls.length, `${name}: ${op}`).toBe(0);
      }
    }
    expect(readingStore.byId(reading.id)).toBeDefined();
  });

  it("still turns away forged and expired tokens with a 401, because they are checked first", async () => {
    revokedTokenStore.failAll(new Error("database down"));
    const user = seedUser();

    const forged = await me(signToken({ sub: user.id }, {}, "q".repeat(40)));
    const expired = await me(signToken({ sub: user.id }, { expiresIn: -60 }));
    const malformed = await me("garbage");

    expect([forged.status, expired.status, malformed.status]).toEqual([401, 401, 401]);
  });
});

describe("the cost of checking", () => {
  it("is one primary-key lookup per authenticated request, and none for a bad token", async () => {
    const { token } = await arrange();
    fakePrisma.revokedToken.findUnique.mockClear();

    await me(token);
    await me(token);
    await request(app).get("/api/reports").set("Authorization", bearer(token));
    await me("not.a.jwt");
    await request(app).get("/api/auth/me");

    expect(fakePrisma.revokedToken.findUnique).toHaveBeenCalledTimes(3);
    for (const [args] of fakePrisma.revokedToken.findUnique.mock.calls as Array<[{ where: { tokenId: string } }]>) {
      expect(Object.keys(args.where)).toEqual(["tokenId"]);
    }
  });

  it("is not triggered by routes that need no token", async () => {
    await request(app).get("/api/health");
    await request(app).post("/api/auth/login").send({ email: "nobody@example.com", password: "x" });

    expect(fakePrisma.revokedToken.findUnique).not.toHaveBeenCalled();
  });
});

describe("login and registration are unchanged", () => {
  it("login still answers exactly as before, now with a token that can be revoked", async () => {
    const user = seedUser({ email: "asha@example.com", name: "Asha Verma" });

    const res = await request(app).post("/api/auth/login").send({ email: user.email, password: VALID_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      message: "Login successful.",
      data: { user: { id: user.id, email: "asha@example.com" }, token: expect.any(String) },
    });
    expect(Object.keys(res.body).sort()).toEqual(["data", "message", "success"]);
    expect(Object.keys(res.body.data).sort()).toEqual(["token", "user"]);
    expect(claims(res.body.data.token)).toMatchObject({ sub: user.id, jti: expect.any(String) });
  });

  it("registration issues a revocable token too", async () => {
    const res = await request(app).post("/api/auth/register").send(validRegistration);

    expect(res.status).toBe(201);
    const token = res.body.data.token as string;
    expect((await me(token)).status).toBe(200);
    expect((await logout(token)).status).toBe(200);
    expect((await me(token)).status).toBe(401);
  });

  it("a failed login creates no revocation records", async () => {
    seedUser({ email: "asha@example.com" });

    await request(app).post("/api/auth/login").send({ email: "asha@example.com", password: "WrongPassword1!" });

    expect(revokedTokenStore.size).toBe(0);
  });
});
