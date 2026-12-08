import bcrypt from "bcryptjs";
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
  validRegistration,
} from "../helpers/auth.js";
import { makeUniqueConstraintError, userStore } from "../helpers/fake-prisma.js";

const register = (body: unknown) => request(app).post("/api/auth/register").send(body as object);

describe("POST /api/auth/register", () => {
  it("creates the user and returns 201 with the public user and a JWT", async () => {
    const res = await register(validRegistration);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      success: true,
      message: expect.any(String),
      data: {
        user: {
          id: expect.any(String),
          name: validRegistration.name,
          email: validRegistration.email,
        },
        token: expect.any(String),
      },
    });

    // Identity in the token is the stored user's id, carried in `sub`.
    const claims = jwt.verify(res.body.data.token, JWT_SECRET) as jwt.JwtPayload;
    expect(claims.sub).toBe(res.body.data.user.id);
    expect(userStore.all()).toHaveLength(1);
    expect(userStore.all()[0]?.id).toBe(claims.sub);
    expect(res.body.data.user.role).toBe("PATIENT");
  });

  it("never accepts a caller-selected role", async () => {
    const res = await register({ ...validRegistration, role: "ADMIN" });

    expect(res.status).toBe(201);
    expect(res.body.data.user.role).toBe("PATIENT");
    expect(userStore.all()[0]?.role).toBe("PATIENT");
  });

  it("stores a bcrypt hash, never the plaintext password", async () => {
    await register(validRegistration);

    const stored = userStore.byEmail(validRegistration.email);
    expect(stored).toBeDefined();
    expect(stored!.passwordHash).not.toBe(VALID_PASSWORD);
    expect(stored!.passwordHash).not.toContain(VALID_PASSWORD);
    await expect(bcrypt.compare(VALID_PASSWORD, stored!.passwordHash)).resolves.toBe(true);
  });

  it("never returns the password or its hash", async () => {
    const res = await register(validRegistration);
    const stored = userStore.byEmail(validRegistration.email)!;

    expectNoSecrets(res.body, VALID_PASSWORD, stored.passwordHash);
  });

  it("trims and lowercases the email before storing and returning it", async () => {
    const res = await register({
      ...validRegistration,
      email: "  Asha.Verma@Example.COM  ",
    });

    expect(res.status).toBe(201);
    expect(res.body.data.user.email).toBe("asha.verma@example.com");
    expect(userStore.all().map((u) => u.email)).toEqual(["asha.verma@example.com"]);
  });

  it("ignores a client-supplied id and any other unexpected fields", async () => {
    const attackerId = "11111111-1111-4111-8111-111111111111";
    const res = await register({
      ...validRegistration,
      id: attackerId,
      createdAt: "1999-01-01T00:00:00.000Z",
      passwordHash: "attacker-chosen-hash",
    });

    expect(res.status).toBe(201);
    expect(res.body.data.user.id).not.toBe(attackerId);
    expect(userStore.all()[0]?.passwordHash).not.toBe("attacker-chosen-hash");
  });

  describe("duplicate email", () => {
    it("returns 409 and keeps the original account untouched", async () => {
      const existing = seedUser({ email: validRegistration.email, password: "OriginalPass1!" });

      const res = await register(validRegistration);

      expect(res.status).toBe(409);
      expectErrorEnvelope(res.body);
      expect(userStore.all()).toHaveLength(1);
      expect(userStore.all()[0]?.passwordHash).toBe(existing.passwordHash);
    });

    it("treats a differently-cased or padded email as the same address", async () => {
      seedUser({ email: validRegistration.email });

      const res = await register({
        ...validRegistration,
        email: `  ${validRegistration.email.toUpperCase()} `,
      });

      expect(res.status).toBe(409);
      expect(userStore.all()).toHaveLength(1);
    });

    it("maps a database unique-constraint error (concurrent signup race) to 409", async () => {
      // Lookup finds nothing, but the insert still loses the race.
      userStore.failCreate(await makeUniqueConstraintError());

      const res = await register(validRegistration);

      expect(res.status).toBe(409);
      expectErrorEnvelope(res.body);
    });
  });

  describe("validation", () => {
    it.each([
      ["no @", "not-an-email"],
      ["no local part", "@example.com"],
      ["no domain", "user@"],
      ["empty", ""],
      ["whitespace only", "   "],
      ["not a string", 12345],
    ])("rejects an invalid email (%s)", async (_label, email) => {
      const res = await register({ ...validRegistration, email });

      expectValidationFailure(res);
      expect(userStore.all()).toHaveLength(0);
    });

    it.each([
      ["very short", "Ab1"],
      ["empty", ""],
      ["not a string", 123456789012],
    ])("rejects an unacceptable password (%s)", async (_label, password) => {
      const res = await register({ ...validRegistration, password });

      expectValidationFailure(res);
      expect(userStore.all()).toHaveLength(0);
    });

    it.each(["name", "email", "password"])("rejects a missing %s", async (field) => {
      const body: Record<string, unknown> = { ...validRegistration };
      delete body[field];

      const res = await register(body);

      expectValidationFailure(res);
      expect(userStore.all()).toHaveLength(0);
    });

    it("rejects an empty name", async () => {
      const res = await register({ ...validRegistration, name: "   " });

      expectValidationFailure(res);
      expect(userStore.all()).toHaveLength(0);
    });

    it("rejects an empty body", async () => {
      expectValidationFailure(await register({}));
    });

    it("rejects malformed JSON with a 4xx error envelope", async () => {
      const res = await request(app)
        .post("/api/auth/register")
        .set("Content-Type", "application/json")
        .send('{"name": "Asha", "email": ');

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expectErrorEnvelope(res.body);
    });

    it("does not echo the submitted password back in an error", async () => {
      const res = await register({ ...validRegistration, email: "nope", password: "Ab1" });

      expectNoSecrets(res.body, "Ab1");
    });
  });

  it("hides internal error details when the database fails", async () => {
    userStore.failReads(new Error("connect ECONNREFUSED 10.1.2.3:5432 user=sweety pw=hunter2"));
    userStore.failCreate(new Error("connect ECONNREFUSED 10.1.2.3:5432 user=sweety pw=hunter2"));

    const res = await register(validRegistration);

    expect(res.status).toBe(500);
    expectErrorEnvelope(res.body);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|hunter2|stack/i);
    expect(JSON.stringify(res.body)).not.toContain(JWT_SECRET);
  });
});
