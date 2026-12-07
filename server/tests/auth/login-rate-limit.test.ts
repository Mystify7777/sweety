import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import app from "../../src/app.js";
import {
  LOGIN_RATE_LIMIT_MESSAGE,
  loginRateLimiter,
} from "../../src/middleware/login-rate-limit.middleware.js";
import {
  VALID_PASSWORD,
  bearer,
  expectErrorEnvelope,
  expectNoSecrets,
  seedUser,
  signToken,
  validRegistration,
} from "../helpers/auth.js";
import { fakePrisma, userStore } from "../helpers/fake-prisma.js";

/**
 * Login rate limiting as the real application serves it: the real login route
 * and handler, with the limiter's state reset between tests. The limiter's
 * branches are covered exhaustively, with a controlled clock, in
 * login-rate-limit.middleware.test.ts; this file checks the wiring and the
 * behaviour a client actually sees.
 */

const WRONG = "WrongPassword1!";
const WINDOW_MS = 15 * 60 * 1000;

const login = (body: unknown) => request(app).post("/api/auth/login").send(body as object);
const failWith = (email: string) => login({ email, password: WRONG });

const rateLimit = (res: { headers: Record<string, string> }) => ({
  limit: res.headers["ratelimit-limit"],
  remaining: res.headers["ratelimit-remaining"],
  reset: res.headers["ratelimit-reset"],
  retryAfter: res.headers["retry-after"],
});

const THROTTLED = { success: false, message: LOGIN_RATE_LIMIT_MESSAGE };

beforeEach(() => {
  loginRateLimiter.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /api/auth/login rate limiting", () => {
  describe("throttling repeated failures", () => {
    it("answers the first five failures normally and throttles the sixth", async () => {
      const user = seedUser({ email: "asha@example.com" });

      const results = [];
      for (let i = 0; i < 6; i++) results.push(await failWith(user.email));

      expect(results.slice(0, 5).map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
      expect(results[5]?.status).toBe(429);
      expect(results[5]?.body).toEqual(THROTTLED);
      expectErrorEnvelope(results[5]?.body);
    });

    it("counts down the attempts left in the rate-limit headers", async () => {
      const user = seedUser({ email: "asha@example.com" });

      const remaining: Array<string | undefined> = [];
      for (let i = 0; i < 5; i++) remaining.push(rateLimit(await failWith(user.email)).remaining);

      expect(remaining).toEqual(["4", "3", "2", "1", "0"]);
    });

    it("tells a throttled client when to retry, in seconds, within the 15 minute window", async () => {
      const user = seedUser({ email: "asha@example.com" });
      for (let i = 0; i < 5; i++) await failWith(user.email);

      const blocked = await failWith(user.email);

      const headers = rateLimit(blocked);
      expect(headers.limit).toBe("5");
      expect(headers.remaining).toBe("0");
      expect(Number(headers.retryAfter)).toBeGreaterThan(0);
      expect(Number(headers.retryAfter)).toBeLessThanOrEqual(WINDOW_MS / 1000);
      expect(headers.reset).toBe(headers.retryAfter);
    });

    it("refuses the correct password too while throttled, and issues no token", async () => {
      const user = seedUser({ email: "asha@example.com" });
      for (let i = 0; i < 5; i++) await failWith(user.email);

      const res = await login({ email: user.email, password: VALID_PASSWORD });

      expect(res.status).toBe(429);
      expect(res.body).toEqual(THROTTLED);
      expect(JSON.stringify(res.body)).not.toMatch(/token|eyJ/i);
    });

    it("answers a throttled request without querying the database or checking a password", async () => {
      const user = seedUser({ email: "asha@example.com" });
      for (let i = 0; i < 5; i++) await failWith(user.email);
      fakePrisma.user.findUnique.mockClear();

      const res = await login({ email: user.email, password: VALID_PASSWORD });

      expect(res.status).toBe(429);
      expect(fakePrisma.user.findUnique).not.toHaveBeenCalled();
    });

    it("treats spelling variants of one email as one account", async () => {
      seedUser({ email: "asha@example.com" });

      await failWith("asha@example.com");
      await failWith("ASHA@Example.com");
      await failWith("  asha@example.com  ");
      await failWith("Asha@EXAMPLE.COM");
      await failWith("asha@example.com");

      expect((await failWith(" ASHA@example.com ")).status).toBe(429);
    });
  });

  describe("expiry", () => {
    it("lets the client try again once the 15 minute window has passed", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
      const user = seedUser({ email: "asha@example.com" });
      for (let i = 0; i < 5; i++) await failWith(user.email);
      expect((await failWith(user.email)).status).toBe(429);

      vi.setSystemTime(new Date("2026-06-01T09:14:59Z"));
      const justBefore = await login({ email: user.email, password: VALID_PASSWORD });
      expect(justBefore.status).toBe(429);
      expect(rateLimit(justBefore).retryAfter).toBe("1");

      vi.setSystemTime(new Date("2026-06-01T09:15:00Z"));
      const justAfter = await login({ email: user.email, password: VALID_PASSWORD });
      expect(justAfter.status).toBe(200);
      expect(justAfter.body.data.token).toEqual(expect.any(String));
    });

    it("starts a full budget again after the window", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
      const user = seedUser({ email: "asha@example.com" });
      for (let i = 0; i < 5; i++) await failWith(user.email);

      vi.setSystemTime(new Date("2026-06-01T09:15:00Z"));
      const results = [];
      for (let i = 0; i < 6; i++) results.push((await failWith(user.email)).status);

      expect(results).toEqual([401, 401, 401, 401, 401, 429]);
    });
  });

  describe("not revealing which emails exist", () => {
    // The two sequences below must be indistinguishable to a client: if the
    // limiter reacted differently to a registered email, it would be an oracle.
    it("treats a registered email and an unregistered one identically, response for response", async () => {
      vi.useFakeTimers({ toFake: ["Date"] }); // freeze time so reset figures can be compared exactly
      vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
      seedUser({ email: "registered@example.com" });

      const observe = async (email: string) => {
        const seen = [];
        for (let i = 0; i < 7; i++) {
          const res = await failWith(email);
          seen.push({ status: res.status, body: res.body, ...rateLimit(res) });
        }
        return seen;
      };

      const registered = await observe("registered@example.com");
      loginRateLimiter.reset();
      const unregistered = await observe("nobody-here@example.com");

      expect(unregistered).toEqual(registered);
      expect(registered.map((r) => r.status)).toEqual([401, 401, 401, 401, 401, 429, 429]);
    });

    it("answers a throttled request with a message that names no email and no account state", async () => {
      seedUser({ email: "registered@example.com" });

      for (const email of ["registered@example.com", "unknown@example.com"]) {
        loginRateLimiter.reset();
        for (let i = 0; i < 5; i++) await failWith(email);

        const blocked = await failWith(email);

        expect(blocked.status).toBe(429);
        expect(Object.keys(blocked.body).sort()).toEqual(["message", "success"]);
        expect(blocked.body.message).toBe(LOGIN_RATE_LIMIT_MESSAGE);
        expect(JSON.stringify(blocked.body)).not.toContain(email);
        expect(JSON.stringify(blocked.body)).not.toMatch(/exist|registered|locked|account/i);
      }
    });

    it("throttles an unregistered email after the same number of attempts as a registered one", async () => {
      seedUser({ email: "registered@example.com" });
      const countUntilThrottled = async (email: string) => {
        loginRateLimiter.reset();
        let n = 0;
        while ((await failWith(email)).status !== 429 && n < 20) n++;
        return n;
      };

      expect(await countUntilThrottled("registered@example.com")).toBe(5);
      expect(await countUntilThrottled("unregistered@example.com")).toBe(5);
    });
  });

  describe("normal authentication is unaffected", () => {
    it("still logs in with correct credentials, exactly as before", async () => {
      const user = seedUser({ email: "asha@example.com", name: "Asha Verma" });

      const res = await login({ email: user.email, password: VALID_PASSWORD });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        message: "Login successful.",
        data: { user: { id: user.id, email: "asha@example.com" }, token: expect.any(String) },
      });
      expectNoSecrets(res.body, VALID_PASSWORD, user.passwordHash);
    });

    it("reports the full budget on a successful response", async () => {
      const user = seedUser({ email: "asha@example.com" });

      const res = await login({ email: user.email, password: VALID_PASSWORD });

      expect(rateLimit(res)).toMatchObject({ limit: "5", remaining: "5" });
      expect(res.headers["retry-after"]).toBeUndefined();
    });

    it("lets a user who mistyped a few times in, and then forgives those mistakes", async () => {
      const user = seedUser({ email: "asha@example.com" });
      for (let i = 0; i < 4; i++) await failWith(user.email);

      const ok = await login({ email: user.email, password: VALID_PASSWORD });
      expect(ok.status).toBe(200);
      expect(rateLimit(ok).remaining).toBe("5");

      // The earlier mistakes no longer count: a full budget is available again.
      const results = [];
      for (let i = 0; i < 6; i++) results.push((await failWith(user.email)).status);
      expect(results).toEqual([401, 401, 401, 401, 401, 429]);
    });

    it("never counts successful logins against the limit", async () => {
      const user = seedUser({ email: "asha@example.com" });

      for (let i = 0; i < 12; i++) {
        expect((await login({ email: user.email, password: VALID_PASSWORD })).status, `login ${i + 1}`).toBe(200);
      }
    });

    it("does not count requests that fail validation or hit a server error", async () => {
      const user = seedUser({ email: "asha@example.com" });

      for (let i = 0; i < 12; i++) {
        expect((await login({ email: user.email })).status).toBe(400); // no password
        expect((await login({ email: "not-an-email", password: WRONG })).status).toBe(400);
        expect((await login({})).status).toBe(400);
      }
      const malformed = await request(app).post("/api/auth/login").set("Content-Type", "application/json").send("{ nope");
      expect(malformed.status).toBe(400);
      userStore.failReads(new Error("connection lost"));
      expect((await failWith(user.email)).status).toBe(500);
      userStore.clear();
      seedUser({ email: "asha@example.com" });

      const results = [];
      for (let i = 0; i < 6; i++) results.push((await failWith(user.email)).status);
      expect(results).toEqual([401, 401, 401, 401, 401, 429]);
    });
  });

  describe("scope", () => {
    it("throttles one account without affecting another", async () => {
      const asha = seedUser({ email: "asha@example.com" });
      const ravi = seedUser({ email: "ravi@example.com" });
      for (let i = 0; i < 5; i++) await failWith(asha.email);
      expect((await failWith(asha.email)).status).toBe(429);

      const res = await login({ email: ravi.email, password: VALID_PASSWORD });

      expect(res.status).toBe(200);
    });

    it("leaves every other route unaffected while login is throttled", async () => {
      const asha = seedUser({ email: "asha@example.com" });
      for (let i = 0; i < 5; i++) await failWith(asha.email);
      expect((await failWith(asha.email)).status).toBe(429);
      const token = signToken({ sub: asha.id });

      const health = await request(app).get("/api/health");
      const me = await request(app).get("/api/auth/me").set("Authorization", bearer(token));
      const register = await request(app)
        .post("/api/auth/register")
        .send({ ...validRegistration, email: "new-person@example.com" });
      const readings = await request(app).get("/api/readings").set("Authorization", bearer(token));
      const unauthenticated = await request(app).get("/api/readings");

      expect(health.status).toBe(200);
      expect(me.status).toBe(200);
      expect(register.status).toBe(201);
      expect(readings.status).toBe(200);
      expect(unauthenticated.status).toBe(401); // refused for lack of a token, not for rate limiting
      for (const res of [health, me, register, readings, unauthenticated]) {
        expect(res.headers["ratelimit-limit"]).toBeUndefined();
      }
    });

    it("does not count registrations or other auth requests against the login budget", async () => {
      const user = seedUser({ email: "asha@example.com" });
      for (let i = 0; i < 3; i++) {
        await request(app).post("/api/auth/register").send({ ...validRegistration, email: "asha@example.com" }); // 409s
        await request(app).get("/api/auth/me");
      }

      const results = [];
      for (let i = 0; i < 6; i++) results.push((await failWith(user.email)).status);
      expect(results).toEqual([401, 401, 401, 401, 401, 429]);
    });

    it("only rate limits POST /api/auth/login", async () => {
      const res = await request(app).get("/api/auth/login");

      expect(res.status).toBe(404);
      expect(res.headers["ratelimit-limit"]).toBeUndefined();
    });
  });
});
