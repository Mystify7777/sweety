import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createInvitationRateLimiters, INVITATION_RATE_LIMITS } from "../../src/modules/assignments/invitation-rate-limit.middleware.js";

function setup(options: { maxKeys?: number } = {}) {
  const clock = { now: 1_000_000 };
  const limits = createInvitationRateLimiters({ now: () => clock.now, ...options });
  const app = express();
  app.set("trust proxy", true);
  app.use((req, _res, next) => {
    const user = req.header("x-user-id");
    if (user) req.auth = { userId: user, role: "PATIENT" };
    next();
  });
  app.post("/create", limits.creation, (_req, res) => res.sendStatus(201));
  app.post("/redeem", limits.redemption, (_req, res) => res.sendStatus(202));
  return { app, clock, limits };
}

describe("invitation throttles", () => {
  it("uses the fixed creation and redemption policy values", () => {
    expect(INVITATION_RATE_LIMITS).toMatchObject({
      creation: { limit: 5, windowMs: 60 * 60 * 1000 },
      redemption: { limit: 10, windowMs: 15 * 60 * 1000 },
      maxKeys: 10_000,
    });
  });

  it("allows five creations per patient per hour and isolates patient accounts", async () => {
    const { app, clock } = setup();
    for (let i = 0; i < 5; i++) expect((await request(app).post("/create").set("x-user-id", "patient-a")).status).toBe(201);
    expect((await request(app).post("/create").set("x-user-id", "patient-a")).status).toBe(429);
    expect((await request(app).post("/create").set("x-user-id", "patient-b")).status).toBe(201);
    clock.now += 60 * 60 * 1000;
    expect((await request(app).post("/create").set("x-user-id", "patient-a")).status).toBe(201);
  });

  it("shares ten redemption attempts per source IP across accounts and resets after 15 minutes", async () => {
    const { app, clock } = setup();
    for (let i = 0; i < 10; i++) {
      expect((await request(app).post("/redeem").set("x-user-id", `doctor-${i}`).set("x-forwarded-for", "198.51.100.4")).status).toBe(202);
    }
    const blocked = await request(app).post("/redeem").set("x-user-id", "another-doctor").set("x-forwarded-for", "198.51.100.4");
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBe("900");
    expect((await request(app).post("/redeem").set("x-user-id", "another-doctor").set("x-forwarded-for", "198.51.100.5")).status).toBe(202);
    clock.now += 15 * 60 * 1000;
    expect((await request(app).post("/redeem").set("x-user-id", "another-doctor").set("x-forwarded-for", "198.51.100.4")).status).toBe(202);
  });

  it("bounds the in-memory key space", async () => {
    const { app, limits } = setup({ maxKeys: 2 });
    for (const ip of ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) {
      await request(app).post("/redeem").set("x-user-id", "doctor").set("x-forwarded-for", ip);
    }
    expect(limits.redemptionCounter.size).toBe(2);
  });
});
