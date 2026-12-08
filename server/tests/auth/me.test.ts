import request from "supertest";
import { describe, expect, it } from "vitest";

import app from "../../src/app.js";
import {
  VALID_PASSWORD,
  bearer,
  expectErrorEnvelope,
  expectNoSecrets,
  seedUser,
  signToken,
  userFrom,
  validRegistration,
} from "../helpers/auth.js";
import { userStore } from "../helpers/fake-prisma.js";

const me = (token?: string) => {
  const req = request(app).get("/api/auth/me");
  return token === undefined ? req : req.set("Authorization", bearer(token));
};

describe("GET /api/auth/me", () => {
  it("returns the authenticated user's public profile", async () => {
    const user = seedUser({ name: "Asha Verma", email: "asha@example.com" });

    const res = await me(signToken({ sub: user.id }));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, message: expect.any(String) });
    expect(userFrom(res.body)).toMatchObject({
      id: user.id,
      name: "Asha Verma",
      email: "asha@example.com",
      role: "PATIENT",
      gender: null,
      genderDescription: null,
      dateOfBirth: null,
      createdAt: user.createdAt.toISOString(),
    });
  });

  it("never exposes the password hash", async () => {
    const user = seedUser();

    const res = await me(signToken({ sub: user.id }));

    expect(res.status).toBe(200);
    expectNoSecrets(res.body, VALID_PASSWORD, user.passwordHash);
  });

  it("rejects an unauthenticated request with 401", async () => {
    const res = await me();

    expect(res.status).toBe(401);
    expectErrorEnvelope(res.body);
  });

  it("returns 404 when the token is valid but the user no longer exists", async () => {
    const user = seedUser();
    const token = signToken({ sub: user.id });
    userStore.remove(user.id);

    const res = await me(token);

    expect(res.status).toBe(404);
    expectErrorEnvelope(res.body);
    expect((res.body as { data?: unknown }).data).toBeUndefined();
  });

  it("hides internal error details when the database fails", async () => {
    const user = seedUser();
    userStore.failReads(new Error("connect ECONNREFUSED 10.1.2.3:5432 user=sweety pw=hunter2"));

    const res = await me(signToken({ sub: user.id }));

    expect(res.status).toBe(500);
    expectErrorEnvelope(res.body);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|hunter2|stack/i);
  });

  it("works end to end: the token from register identifies the new user", async () => {
    const registered = await request(app).post("/api/auth/register").send(validRegistration);
    expect(registered.status).toBe(201);

    const res = await me(registered.body.data.token);

    expect(res.status).toBe(200);
    expect(userFrom(res.body)).toMatchObject({
      id: registered.body.data.user.id,
      email: validRegistration.email,
    });
  });

  it("works end to end: the token from login identifies the user", async () => {
    const user = seedUser({ email: "asha@example.com" });
    const loggedIn = await request(app)
      .post("/api/auth/login")
      .send({ email: "asha@example.com", password: VALID_PASSWORD });
    expect(loggedIn.status).toBe(200);

    const res = await me(loggedIn.body.data.token);

    expect(res.status).toBe(200);
    expect(userFrom(res.body).id).toBe(user.id);
  });
});
