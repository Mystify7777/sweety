import jwt from "jsonwebtoken";
import request from "supertest";
import { describe, expect, it } from "vitest";

import app from "../../src/app.js";
import {
  JWT_SECRET,
  bearer,
  expectErrorEnvelope,
  seedUser,
  signToken,
  userFrom,
} from "../helpers/auth.js";

/**
 * The middleware is exercised through GET /api/auth/me, the only protected
 * route in this milestone. Every rejection must be a 401 error envelope.
 */
const me = (authorization?: string) => {
  const req = request(app).get("/api/auth/me");
  return authorization === undefined ? req : req.set("Authorization", authorization);
};

function expectRejected(res: { status: number; body: unknown }) {
  expect(res.status).toBe(401);
  expectErrorEnvelope(res.body);
  expect(JSON.stringify(res.body)).not.toContain(JWT_SECRET);
  expect((res.body as { data?: unknown }).data).toBeUndefined();
}

describe("JWT authentication middleware", () => {
  it("accepts a valid token", async () => {
    const user = seedUser();

    const res = await me(bearer(signToken({ sub: user.id })));

    expect(res.status).toBe(200);
    expect(userFrom(res.body).id).toBe(user.id);
  });

  describe("missing or wrongly formatted credentials", () => {
    it("rejects a request with no Authorization header", async () => {
      expectRejected(await me());
    });

    it.each([
      ["empty value", ""],
      ["scheme without a token", "Bearer"],
      ["scheme with blank token", "Bearer   "],
      ["a different scheme", "Basic dXNlcjpwYXNz"],
    ])("rejects %s", async (_label, header) => {
      expectRejected(await me(header));
    });

    it("rejects a raw token that is missing the Bearer scheme", async () => {
      const user = seedUser();

      expectRejected(await me(signToken({ sub: user.id })));
    });
  });

  describe("invalid tokens", () => {
    it.each([
      ["random text", "not-a-jwt"],
      ["three junk segments", "abc.def.ghi"],
      ["truncated token", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0"],
    ])("rejects a malformed token (%s)", async (_label, token) => {
      expectRejected(await me(bearer(token)));
    });

    it("rejects an expired token even though the signature is valid", async () => {
      const user = seedUser();
      const expired = signToken({ sub: user.id }, { expiresIn: -60 });

      expectRejected(await me(bearer(expired)));
    });

    it("rejects a token signed with a different secret", async () => {
      const user = seedUser();
      const forged = signToken({ sub: user.id }, {}, "some-other-secret-that-is-32-chars-long!!");

      expectRejected(await me(bearer(forged)));
    });

    it("rejects a token whose payload was edited after signing", async () => {
      const victim = seedUser({ email: "victim@example.com" });
      const attacker = seedUser({ email: "attacker@example.com" });
      const [header, , signature] = signToken({ sub: attacker.id }).split(".");
      const forgedPayload = Buffer.from(
        JSON.stringify({ sub: victim.id, iat: Math.floor(Date.now() / 1000) }),
      ).toString("base64url");

      expectRejected(await me(bearer(`${header}.${forgedPayload}.${signature}`)));
    });

    it("rejects an unsigned token (alg: none)", async () => {
      const user = seedUser();
      const unsigned = jwt.sign({ sub: user.id }, "", { algorithm: "none" });

      expectRejected(await me(bearer(unsigned)));
    });

    it("rejects a correctly signed token that has no subject claim", async () => {
      const user = seedUser();

      expectRejected(await me(bearer(signToken({ userId: user.id, id: user.id }))));
    });
  });

  describe("identity comes from verified token claims", () => {
    it("resolves the user named by the token's sub claim", async () => {
      const alice = seedUser({ email: "alice@example.com", name: "Alice" });
      const bob = seedUser({ email: "bob@example.com", name: "Bob" });

      const asAlice = await me(bearer(signToken({ sub: alice.id })));
      const asBob = await me(bearer(signToken({ sub: bob.id })));

      expect(userFrom(asAlice.body)).toMatchObject({ id: alice.id, email: "alice@example.com" });
      expect(userFrom(asBob.body)).toMatchObject({ id: bob.id, email: "bob@example.com" });
    });

    it("ignores user ids supplied by the client in the query, headers, or body", async () => {
      const alice = seedUser({ email: "alice@example.com" });
      const bob = seedUser({ email: "bob@example.com" });

      const res = await request(app)
        .get("/api/auth/me")
        .query({ id: bob.id, userId: bob.id, sub: bob.id })
        .set("Authorization", bearer(signToken({ sub: alice.id })))
        .set("X-User-Id", bob.id)
        .send({ id: bob.id, userId: bob.id });

      expect(res.status).toBe(200);
      expect(userFrom(res.body).id).toBe(alice.id);
    });

    it("does not authenticate from a client-supplied id when no token is sent", async () => {
      const bob = seedUser();

      const res = await request(app)
        .get("/api/auth/me")
        .query({ id: bob.id, userId: bob.id })
        .set("X-User-Id", bob.id);

      expectRejected(res);
    });
  });
});
