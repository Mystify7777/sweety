import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import {
  LOGIN_RATE_LIMIT_DEFAULTS,
  LOGIN_RATE_LIMIT_MESSAGE,
  createLoginRateLimiter,
  type LoginRateLimiterOptions,
} from "../../src/middleware/login-rate-limit.middleware.js";

/**
 * The limiter in isolation: a tiny Express app with a stub login handler and a
 * clock the test controls, so every branch is exact and nothing waits in real
 * time. The wiring into the real login route is covered in
 * login-rate-limit.test.ts.
 */

const WINDOW = 60_000;

/** A stub login handler whose outcome the request body chooses. */
type Outcome = "fail" | "ok" | "invalid" | "error" | "fail-send" | "fail-end" | "fail-status" | "fail-writehead";

function setup(
  overrides: Partial<LoginRateLimiterOptions> = {},
  { trustProxy = true, handlerDelayMs = 0 }: { trustProxy?: boolean; handlerDelayMs?: number } = {},
) {
  const clock = { t: 1_000_000 };
  const limiter = createLoginRateLimiter({
    windowMs: WINDOW,
    maxFailuresPerAccount: 3,
    maxFailuresPerIp: 6,
    maxKeys: 1000,
    now: () => clock.t,
    ...overrides,
  });
  const reached = { login: 0, other: 0 };

  const app = express();
  if (trustProxy) app.set("trust proxy", true);
  app.use(express.json());
  app.post("/login", limiter.middleware, async (req, res) => {
    reached.login += 1;
    if (handlerDelayMs) await new Promise((r) => setTimeout(r, handlerDelayMs));
    // Like the real controller: a body without a usable email is a 400, never a failed guess.
    const email = req.body?.email;
    const usable = typeof email === "string" && email.trim() !== "";
    const outcome: Outcome = usable ? (req.body?.outcome ?? "fail") : "invalid";

    switch (outcome) {
      case "ok":
        res.status(200).json({ success: true });
        return;
      case "invalid":
        res.status(400).json({ success: false, message: "Enter a valid email address." });
        return;
      case "error":
        throw new Error("boom");
      case "fail-send":
        res.status(401).send("nope");
        return;
      case "fail-end":
        res.status(401).end();
        return;
      case "fail-status":
        res.sendStatus(401);
        return;
      case "fail-writehead":
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      default:
        res.status(401).json({ success: false, message: "Invalid email or password." });
    }
  });
  app.post("/register", (_req, res) => {
    reached.other += 1;
    res.status(201).json({ success: true });
  });
  app.get("/other", (_req, res) => {
    reached.other += 1;
    res.json({ success: true });
  });
  app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ success: false, message: "Internal server error." });
  });

  const attempt = (
    body: Record<string, unknown> | undefined,
    ip = "198.51.100.1",
  ) => {
    let req = request(app).post("/login").set("X-Forwarded-For", ip);
    if (body !== undefined) req = req.send(body);
    return req;
  };
  const login = (email: string, outcome: Outcome = "fail", ip?: string) =>
    attempt({ email, password: "pw", outcome }, ip);

  return { app, limiter, clock, reached, attempt, login };
}

const rl = (res: { headers: Record<string, string> }) => ({
  limit: res.headers["ratelimit-limit"],
  remaining: res.headers["ratelimit-remaining"],
  reset: res.headers["ratelimit-reset"],
  retryAfter: res.headers["retry-after"],
});

const THROTTLED = { success: false, message: LOGIN_RATE_LIMIT_MESSAGE };

describe("defaults", () => {
  it("allow 5 failures per account and 100 per address in a 15 minute window", () => {
    expect(LOGIN_RATE_LIMIT_DEFAULTS).toMatchObject({
      windowMs: 15 * 60 * 1000,
      maxFailuresPerAccount: 5,
      maxFailuresPerIp: 100,
    });
    expect(LOGIN_RATE_LIMIT_DEFAULTS.maxKeys).toBeGreaterThan(0);
  });

  it("throttle the sixth failed attempt when no overrides are given", async () => {
    const clock = { t: 0 };
    const limiter = createLoginRateLimiter({ now: () => clock.t });
    const app = express();
    app.use(express.json());
    app.post("/login", limiter.middleware, (_req, res) => res.status(401).json({ success: false }));

    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await request(app).post("/login").send({ email: "a@example.com", password: "x" })).status);
    }

    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });
});

describe("the per-account budget", () => {
  it("lets the budgeted number of failures through, then answers 429 in the standard envelope", async () => {
    const { login, reached } = setup();

    for (let i = 0; i < 3; i++) expect((await login("a@example.com")).status).toBe(401);
    const blocked = await login("a@example.com");

    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual(THROTTLED);
    expect(reached.login).toBe(3); // the 429 never reached the login handler
  });

  it("counts down in the rate-limit headers on every response", async () => {
    const { login, clock } = setup();

    const first = await login("a@example.com");
    clock.t += 10_000;
    const second = await login("a@example.com");
    clock.t += 10_000;
    const third = await login("a@example.com");

    expect(rl(first)).toMatchObject({ limit: "3", remaining: "2", reset: "60" });
    expect(rl(second)).toMatchObject({ limit: "3", remaining: "1", reset: "50" });
    expect(rl(third)).toMatchObject({ limit: "3", remaining: "0", reset: "40" });
    expect(first.headers["retry-after"]).toBeUndefined(); // only throttled responses say when to retry
  });

  it("tells a throttled client how long to wait, in seconds", async () => {
    const { login, clock } = setup();
    for (let i = 0; i < 3; i++) await login("a@example.com");
    clock.t += 15_000;

    const blocked = await login("a@example.com");

    expect(rl(blocked)).toEqual({ limit: "3", remaining: "0", reset: "45", retryAfter: "45" });
  });

  it("rounds a fraction of a second up, so a client never retries early", async () => {
    const { login, clock } = setup();
    for (let i = 0; i < 3; i++) await login("a@example.com");
    clock.t += 14_500; // 45.5 s left

    expect((await login("a@example.com")).headers["retry-after"]).toBe("46");
  });

  it("refuses even the correct password once the budget is spent", async () => {
    const { login, reached } = setup();
    for (let i = 0; i < 3; i++) await login("a@example.com");

    const res = await login("a@example.com", "ok");

    expect(res.status).toBe(429);
    expect(res.body).toEqual(THROTTLED);
    expect(reached.login).toBe(3);
  });

  it("does not extend the lockout however long the client keeps trying", async () => {
    const { login, clock } = setup();
    for (let i = 0; i < 3; i++) await login("a@example.com");

    clock.t += 30_000;
    for (let i = 0; i < 10; i++) expect((await login("a@example.com")).status).toBe(429);
    const stillBlocked = await login("a@example.com");
    clock.t += 30_000; // the original window is now over

    expect(rl(stillBlocked).retryAfter).toBe("30");
    expect((await login("a@example.com")).status).toBe(401);
  });

  describe("expiry", () => {
    it("lifts the block exactly when the window ends, with a fresh budget", async () => {
      const { login, clock } = setup();
      for (let i = 0; i < 3; i++) await login("a@example.com");

      clock.t += WINDOW - 1;
      expect((await login("a@example.com")).status).toBe(429);

      clock.t += 1;
      const afterwards = await login("a@example.com");
      expect(afterwards.status).toBe(401);
      expect(rl(afterwards)).toMatchObject({ remaining: "2", reset: "60" });
    });

    it("forgets old failures: a slow trickle never reaches the limit", async () => {
      const { login, clock } = setup();

      for (let i = 0; i < 10; i++) {
        expect((await login("a@example.com")).status).toBe(401);
        clock.t += WINDOW; // each failure lands in its own window
      }
    });

    it("grants a full budget again after a lockout has expired", async () => {
      const { login, clock } = setup();
      for (let i = 0; i < 3; i++) await login("a@example.com");
      clock.t += WINDOW;

      for (let i = 0; i < 3; i++) expect((await login("a@example.com")).status).toBe(401);
      expect((await login("a@example.com")).status).toBe(429);
    });
  });

  describe("independence", () => {
    it("does not throttle a different email from the same address", async () => {
      const { login } = setup();
      for (let i = 0; i < 3; i++) await login("a@example.com");

      expect((await login("b@example.com")).status).toBe(401);
    });

    it("does not throttle the same email from a different address", async () => {
      const { login } = setup();
      for (let i = 0; i < 3; i++) await login("a@example.com", "fail", "198.51.100.1");

      expect((await login("a@example.com", "fail", "198.51.100.2")).status).toBe(401);
      expect((await login("a@example.com", "ok", "198.51.100.3")).status).toBe(200);
    });

    it.each([
      ["upper case", "ALICE@EXAMPLE.COM"],
      ["surrounding spaces", "  alice@example.com  "],
      ["mixed case", "Alice@Example.Com"],
    ])("treats %s as the same account, as the login itself does", async (_label, variant) => {
      const { login } = setup();
      await login("alice@example.com");
      await login(variant);
      await login("alice@example.com");

      expect((await login(variant)).status).toBe(429);
      expect((await login("alice@example.com")).status).toBe(429);
    });
  });
});

describe("the per-address budget", () => {
  it("throttles an address that tries many different emails, even a fresh one", async () => {
    const { login } = setup();
    for (let i = 0; i < 6; i++) expect((await login(`user${i}@example.com`)).status).toBe(401);

    const fresh = await login("never-seen@example.com");

    expect(fresh.status).toBe(429);
    expect(fresh.body).toEqual(THROTTLED);
    expect(rl(fresh)).toMatchObject({ limit: "6", remaining: "0" });
  });

  it("leaves every other address alone", async () => {
    const { login } = setup();
    for (let i = 0; i < 6; i++) await login(`user${i}@example.com`, "fail", "198.51.100.1");

    expect((await login("user0@example.com", "fail", "198.51.100.2")).status).toBe(401);
  });

  it("recovers when its window ends", async () => {
    const { login, clock } = setup();
    for (let i = 0; i < 6; i++) await login(`user${i}@example.com`);
    clock.t += WINDOW;

    expect((await login("fresh@example.com")).status).toBe(401);
  });

  it("reports whichever budget is tighter", async () => {
    const { login } = setup();
    for (let i = 0; i < 5; i++) await login(`user${i}@example.com`); // address: 1 left

    // A brand-new account has 3 attempts left, but the address has only 1.
    const res = await login("new@example.com");

    expect(res.status).toBe(401);
    expect(rl(res)).toMatchObject({ limit: "6", remaining: "0" });
  });

  it("makes a throttled client wait for the later of the budgets that are spent", async () => {
    const { login, clock } = setup();
    await login("a@example.com"); // opens the address window at t0
    clock.t += 20_000;
    for (let i = 0; i < 3; i++) await login("b@example.com"); // b's own window ends at t0+80s
    for (let i = 0; i < 2; i++) await login("c@example.com"); // address budget is now spent

    const both = await login("b@example.com"); // account AND address spent
    const onlyAddress = await login("d@example.com"); // only the address is spent

    expect(rl(both)).toMatchObject({ limit: "3", retryAfter: "60" }); // account: 80s - 20s
    expect(rl(onlyAddress)).toMatchObject({ limit: "6", retryAfter: "40" }); // address: 60s - 20s
  });
});

describe("what counts as a failed attempt", () => {
  it("does not count successful logins, however many, against any budget", async () => {
    const { login } = setup();

    for (let i = 0; i < 20; i++) expect((await login("a@example.com", "ok")).status).toBe(200);

    // The full budget is still there afterwards.
    for (let i = 0; i < 3; i++) expect((await login("a@example.com")).status).toBe(401);
    expect((await login("a@example.com")).status).toBe(429);
  });

  it("clears an account's failures on success", async () => {
    const { login } = setup();
    await login("a@example.com");
    await login("a@example.com");

    const ok = await login("a@example.com", "ok");
    expect(rl(ok)).toMatchObject({ limit: "3", remaining: "3" });

    for (let i = 0; i < 3; i++) expect((await login("a@example.com")).status).toBe(401);
    expect((await login("a@example.com")).status).toBe(429);
  });

  it("does not clear the address budget on success, so a valid account cannot be used to reset it", async () => {
    const { login } = setup();
    for (const email of ["e1", "e1", "e2", "e2", "e3"]) await login(`${email}@example.com`); // 5 failures

    const ok = await login("mine@example.com", "ok"); // a legitimate login from the same address
    // The success took nothing from the address budget and did not refill it.
    expect(rl(ok)).toMatchObject({ limit: "6", remaining: "1" });

    expect((await login("e4@example.com")).status).toBe(401); // the 6th failure
    expect((await login("e5@example.com")).status).toBe(429);
  });

  it("does not count requests that fail validation", async () => {
    const { login } = setup();

    for (let i = 0; i < 20; i++) expect((await login("a@example.com", "invalid")).status).toBe(400);

    for (let i = 0; i < 3; i++) expect((await login("a@example.com")).status).toBe(401);
  });

  it("does not count server errors", async () => {
    const { login } = setup();

    for (let i = 0; i < 20; i++) expect((await login("a@example.com", "error")).status).toBe(500);

    for (let i = 0; i < 3; i++) expect((await login("a@example.com")).status).toBe(401);
  });

  it.each(["fail", "fail-send", "fail-end", "fail-status", "fail-writehead"] as const)(
    "counts a 401 sent as %s",
    async (outcome) => {
      const { login } = setup();

      for (let i = 0; i < 3; i++) expect((await login("a@example.com", outcome)).status).toBe(401);

      expect((await login("a@example.com", outcome)).status).toBe(429);
    },
  );

  it("adds the headers however the response is produced", async () => {
    const { login } = setup();

    for (const outcome of ["fail-send", "fail-end", "fail-status", "fail-writehead"] as const) {
      const res = await login(`${outcome}@example.com`, outcome);
      expect(rl(res), outcome).toMatchObject({ limit: "3", remaining: "2" });
    }
  });

  it("puts the headers on successful responses too", async () => {
    const { login } = setup();

    const ok = await login("a@example.com", "ok");

    expect(rl(ok)).toMatchObject({ limit: "3", remaining: "3", reset: "60" });
  });
});

describe("parallel guesses", () => {
  it("cannot get more attempts through than the budget by sending them all at once", async () => {
    // Each attempt takes a while to be judged; counting only after the answer
    // would let all twelve through before the first failure was recorded.
    const { login, reached } = setup({}, { handlerDelayMs: 40 });

    const responses = await Promise.all(Array.from({ length: 12 }, () => login("a@example.com")));

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 401)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(9);
    expect(reached.login).toBe(3);
  });

  it("holds the address budget against parallel guesses across many emails", async () => {
    const { login, reached } = setup({}, { handlerDelayMs: 40 });

    const responses = await Promise.all(Array.from({ length: 20 }, (_, i) => login(`user${i}@example.com`)));

    expect(responses.filter((r) => r.status === 401)).toHaveLength(6);
    expect(responses.filter((r) => r.status === 429)).toHaveLength(14);
    expect(reached.login).toBe(6);
  });

  it("gives back the slots of parallel successful logins", async () => {
    const { login } = setup({ maxFailuresPerAccount: 5, maxFailuresPerIp: 50 }, { handlerDelayMs: 20 });

    const responses = await Promise.all(Array.from({ length: 5 }, () => login("a@example.com", "ok")));

    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    for (let i = 0; i < 5; i++) expect((await login("a@example.com")).status).toBe(401); // full budget remains
  });
});

describe("what is not limited", () => {
  it("leaves other routes alone while a client is throttled", async () => {
    const { app, login, reached } = setup();
    for (let i = 0; i < 3; i++) await login("a@example.com");
    expect((await login("a@example.com")).status).toBe(429);

    const register = await request(app).post("/register").set("X-Forwarded-For", "198.51.100.1").send({});
    const other = await request(app).get("/other").set("X-Forwarded-For", "198.51.100.1");

    expect([register.status, other.status]).toEqual([201, 200]);
    expect(register.headers["ratelimit-limit"]).toBeUndefined();
    expect(other.headers["ratelimit-limit"]).toBeUndefined();
    expect(reached.other).toBe(2);
  });

  it.each([
    ["no body at all", undefined],
    ["an empty object", {}],
    ["a null email", { email: null, outcome: "invalid" }],
    ["a numeric email", { email: 12345, outcome: "invalid" }],
    ["an array email", { email: ["a@example.com"], outcome: "invalid" }],
    ["an object email", { email: { $ne: "" }, outcome: "invalid" }],
    ["an empty email", { email: "", outcome: "invalid" }],
    ["a blank email", { email: "   ", outcome: "invalid" }],
  ])("handles %s without crashing, counting it, or blocking it", async (_label, body) => {
    const { attempt, reached } = setup();

    for (let i = 0; i < 10; i++) {
      const res = await attempt(body as Record<string, unknown> | undefined);
      expect(res.status, `attempt ${i + 1}`).not.toBe(429);
      expect(res.status).not.toBe(500);
    }
    expect(reached.login).toBe(10);
  });

  it("copes with a very long email", async () => {
    const { login } = setup();
    const huge = `${"a".repeat(5000)}@example.com`;

    for (let i = 0; i < 3; i++) expect((await login(huge)).status).toBe(401);
    expect((await login(huge)).status).toBe(429);
  });
});

describe("identifying the client", () => {
  it("shares one budget between an IPv4 address and its IPv4-mapped IPv6 form", async () => {
    const { login } = setup();
    await login("a@example.com", "fail", "203.0.113.7");
    await login("a@example.com", "fail", "::ffff:203.0.113.7");
    await login("a@example.com", "fail", "203.0.113.7");

    expect((await login("a@example.com", "fail", "::ffff:203.0.113.7")).status).toBe(429);
  });

  it("shares one budget across an IPv6 /64, so rotating addresses does not help", async () => {
    const { login } = setup();
    await login("a@example.com", "fail", "2001:db8:1:2::1");
    await login("a@example.com", "fail", "2001:db8:1:2:aaaa::2");
    await login("a@example.com", "fail", "2001:db8:1:2:ffff:ffff:ffff:ffff");

    expect((await login("a@example.com", "fail", "2001:db8:1:2:1234::9")).status).toBe(429);
  });

  it("keeps different IPv6 networks apart", async () => {
    const { login } = setup();
    for (let i = 0; i < 3; i++) await login("a@example.com", "fail", "2001:db8:1:2::1");

    expect((await login("a@example.com", "fail", "2001:db8:1:3::1")).status).toBe(401);
  });

  it("gives every unrecognisable address one shared budget instead of a fresh one each time", async () => {
    const { login } = setup();

    for (const junk of ["junk-1", "junk-2", "junk-3"]) await login("a@example.com", "fail", junk);

    expect((await login("a@example.com", "fail", "junk-4")).status).toBe(429);
  });

  it("cannot be evaded by sending a different X-Forwarded-For each time when no proxy is trusted", async () => {
    const { login } = setup({}, { trustProxy: false });

    for (let i = 0; i < 3; i++) expect((await login("a@example.com", "fail", `198.51.100.${i + 10}`)).status).toBe(401);

    // Express ignores the header without `trust proxy`, so all of these are one client.
    expect((await login("a@example.com", "fail", "198.51.100.99")).status).toBe(429);
  });
});

describe("bounded memory", () => {
  it("never holds more keys than maxKeys, however many distinct clients and emails arrive", async () => {
    const { login, limiter } = setup({ maxKeys: 5, maxFailuresPerIp: 1000, maxFailuresPerAccount: 1000 });

    for (let i = 0; i < 60; i++) await login(`user${i}@example.com`, "fail", `198.51.100.${(i % 250) + 1}`);

    const { accounts, ips } = limiter.size();
    expect(accounts).toBeLessThanOrEqual(5);
    expect(ips).toBeLessThanOrEqual(5);
  });

  it("stores no entry for requests that were not failed guesses", async () => {
    const { login, limiter } = setup();

    for (let i = 0; i < 10; i++) await login(`ok${i}@example.com`, "ok", `198.51.100.${i + 1}`);
    for (let i = 0; i < 10; i++) await login(`bad${i}@example.com`, "invalid", `198.51.100.${i + 1}`);

    expect(limiter.size()).toEqual({ accounts: 0, ips: 0 });
  });

  it("releases a lapsed key's memory when its window has passed and it is touched again", async () => {
    const { login, limiter, clock } = setup();
    await login("a@example.com");
    expect(limiter.size().accounts).toBe(1);

    clock.t += WINDOW;
    await login("b@example.com");

    expect(limiter.size().accounts).toBe(1); // a's expired entry made way for b's
  });
});

describe("reset", () => {
  it("forgets every counter", async () => {
    const { login, limiter } = setup();
    for (let i = 0; i < 3; i++) await login("a@example.com");
    expect((await login("a@example.com")).status).toBe(429);

    limiter.reset();

    expect((await login("a@example.com")).status).toBe(401);
    expect(limiter.size().accounts).toBe(1);
  });
});
