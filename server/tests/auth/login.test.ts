import jwt from "jsonwebtoken";
import request from "supertest";
import { describe, expect, it } from "vitest";

import app from "../../src/app.js";
import {
  JWT_SECRET,
  VALID_PASSWORD,
  expectErrorEnvelope,
  expectNoSecrets,
  expectValidationFailure,
  seedUser,
} from "../helpers/auth.js";
import { userStore } from "../helpers/fake-prisma.js";

const login = (body: unknown) => request(app).post("/api/auth/login").send(body as object);

describe("POST /api/auth/login", () => {
  it("returns 200 with the public user and a JWT for correct credentials", async () => {
    const user = seedUser({ email: "asha@example.com", name: "Asha Verma" });

    const res = await login({ email: "asha@example.com", password: VALID_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      message: expect.any(String),
      data: {
        user: { id: user.id, name: "Asha Verma", email: "asha@example.com" },
        token: expect.any(String),
      },
    });
    const claims = jwt.verify(res.body.data.token, JWT_SECRET) as jwt.JwtPayload;
    expect(claims.sub).toBe(user.id);
  });

  it("never returns the password or its hash", async () => {
    const user = seedUser();

    const res = await login({ email: user.email, password: VALID_PASSWORD });

    expect(res.status).toBe(200);
    expectNoSecrets(res.body, VALID_PASSWORD, user.passwordHash);
  });

  it("normalizes the email (trim + lowercase) before looking the user up", async () => {
    const user = seedUser({ email: "asha@example.com" });

    const res = await login({ email: "  ASHA@Example.COM ", password: VALID_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(user.id);
  });

  describe("failed authentication", () => {
    it("returns 401 for an incorrect password", async () => {
      const user = seedUser();

      const res = await login({ email: user.email, password: "WrongPassword1!" });

      expect(res.status).toBe(401);
      expectErrorEnvelope(res.body);
      expect(res.body.data).toBeUndefined();
      expectNoSecrets(res.body, "WrongPassword1!", user.passwordHash);
    });

    it("returns the same generic 401 for an unknown email as for a wrong password", async () => {
      const user = seedUser({ email: "known@example.com" });

      const wrongPassword = await login({ email: user.email, password: "WrongPassword1!" });
      const unknownEmail = await login({
        email: "nobody@example.com",
        password: "WrongPassword1!",
      });

      expect(unknownEmail.status).toBe(401);
      expect(unknownEmail.status).toBe(wrongPassword.status);
      // Identical bodies: nothing tells an attacker which emails are registered.
      expect(unknownEmail.body).toEqual(wrongPassword.body);
      expect(JSON.stringify(unknownEmail.body)).not.toContain("nobody@example.com");
    });

    it("does not issue a token on failure", async () => {
      const user = seedUser();

      const res = await login({ email: user.email, password: "WrongPassword1!" });

      expect(JSON.stringify(res.body)).not.toMatch(/token|eyJ/i);
    });
  });

  describe("malformed input", () => {
    it.each([
      ["missing email", { password: VALID_PASSWORD }],
      ["missing password", { email: "asha@example.com" }],
      ["empty body", {}],
      ["invalid email", { email: "not-an-email", password: VALID_PASSWORD }],
      ["empty password", { email: "asha@example.com", password: "" }],
      ["non-string email", { email: { $ne: null }, password: VALID_PASSWORD }],
      ["non-string password", { email: "asha@example.com", password: { $ne: null } }],
    ])("rejects %s", async (_label, body) => {
      seedUser({ email: "asha@example.com" });

      expectValidationFailure(await login(body));
    });

    it("rejects malformed JSON with a 4xx error envelope", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .set("Content-Type", "application/json")
        .send('{"email": ');

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expectErrorEnvelope(res.body);
    });
  });

  it("hides internal error details when the database fails", async () => {
    userStore.failReads(new Error("connect ECONNREFUSED 10.1.2.3:5432 user=sweety pw=hunter2"));

    const res = await login({ email: "asha@example.com", password: VALID_PASSWORD });

    expect(res.status).toBe(500);
    expectErrorEnvelope(res.body);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|hunter2|stack/i);
  });
});
