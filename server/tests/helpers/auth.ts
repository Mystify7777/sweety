import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { expect } from "vitest";

import { userStore, type StoredUser } from "./fake-prisma.js";

/** Same value as `test.env.JWT_SECRET` in vitest.config.ts. */
export const JWT_SECRET = process.env.JWT_SECRET as string;

export const VALID_PASSWORD = "CorrectHorse9!";

export const validRegistration = {
  name: "Asha Verma",
  email: "asha@example.com",
  password: VALID_PASSWORD,
};

/** Insert a user directly into the fake database (bypassing the API). */
export function seedUser(
  overrides: Partial<Pick<StoredUser, "name" | "email" | "role" | "gender" | "genderDescription" | "dateOfBirth">> & {
    password?: string;
  } = {},
): StoredUser {
  return userStore.insert({
    name: overrides.name ?? "Seeded User",
    email: overrides.email ?? "seeded@example.com",
    role: overrides.role ?? "PATIENT",
    gender: overrides.gender ?? null,
    genderDescription: overrides.genderDescription ?? null,
    dateOfBirth: overrides.dateOfBirth ?? null,
    // Low cost factor keeps fixtures fast; the API's own cost is its business.
    passwordHash: bcrypt.hashSync(overrides.password ?? VALID_PASSWORD, 4),
  });
}

/** Sign a token the way a legitimate server would (HS256, shared secret). */
export function signToken(
  claims: Record<string, unknown>,
  options: jwt.SignOptions = {},
  secret: string = JWT_SECRET,
): string {
  return jwt.sign(claims, secret, { expiresIn: "1h", ...options });
}

export const bearer = (token: string) => `Bearer ${token}`;

/** Collect every object key in a JSON value, at any depth. */
export function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys);
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, child]) => [key, ...allKeys(child)]);
  }
  return [];
}

/** A response must never carry password material, in any field or value. */
export function expectNoSecrets(body: unknown, ...secrets: string[]) {
  const serialized = JSON.stringify(body);
  expect(allKeys(body).map((k) => k.toLowerCase())).not.toContain("passwordhash");
  expect(allKeys(body).map((k) => k.toLowerCase())).not.toContain("password");
  for (const secret of secrets) {
    expect(serialized).not.toContain(secret);
  }
}

/** Standard failure envelope: `{ success: false, message }`. */
export function expectErrorEnvelope(body: unknown) {
  expect(body).toMatchObject({ success: false, message: expect.any(String) });
}

/**
 * The contract says "rejected" for invalid input without fixing the status;
 * 400 and 422 are both conventional for Zod validation failures.
 */
export function expectValidationFailure(res: { status: number; body: unknown }) {
  expect([400, 422]).toContain(res.status);
  expectErrorEnvelope(res.body);
}

/**
 * Pull the user object out of a success response. The contract describes
 * `data` as holding "a user object" (register/login: plus a token), so both
 * `data.user` and a bare `data` profile on /me are accepted.
 */
export function userFrom(body: { data?: Record<string, unknown> }) {
  const data = body.data ?? {};
  return (data.user ?? data) as Record<string, unknown>;
}
