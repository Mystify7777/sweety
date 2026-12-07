import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import { JWT_SECRET, bearer, signToken } from "../helpers/auth.js";
import { fakePrisma } from "../helpers/fake-prisma.js";
import {
  AUTH_REQUIRED,
  apiFor,
  deleteAccount,
  expectBadRequest,
  expectErrorEnvelope,
  expectIndistinguishable,
  expectNoInternals,
  expectNotFound,
  expectSuccess,
  makeActor,
  paginationFrom,
  randomId,
  readingStore,
  readingsFrom,
  seedReading,
  validReading,
} from "./support.js";

type Api = ReturnType<typeof apiFor>;

const endpoints: Array<[string, (api: Api) => import("supertest").Test]> = [
  ["POST /", (api) => api.create(validReading())],
  ["GET /", (api) => api.list()],
  ["GET /:id", (api) => api.get(randomId())],
  ["PATCH /:id", (api) => api.update(randomId(), { value: 130 })],
  ["DELETE /:id", (api) => api.remove(randomId())],
];

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** Every way of failing authentication that the middleware must refuse. */
const badCredentials: Array<[string, (req: import("supertest").Test) => import("supertest").Test]> = [
  ["no Authorization header", (r) => r],
  ["an empty Bearer token", (r) => r.set("Authorization", "Bearer ")],
  ["a Basic scheme", (r) => r.set("Authorization", "Basic dXNlcjpwYXNz")],
  ["a malformed token", (r) => r.set("Authorization", bearer("not.a.jwt"))],
  ["an expired token", (r) => r.set("Authorization", bearer(signToken({ sub: randomUUID() }, { expiresIn: -60 })))],
  ["a token signed with another secret", (r) =>
    r.set("Authorization", bearer(jwt.sign({ sub: randomUUID() }, "x".repeat(40))))],
  ["a token without a subject", (r) => r.set("Authorization", bearer(signToken({})))],
  ["a token whose subject is not a UUID", (r) => r.set("Authorization", bearer(signToken({ sub: "admin" })))],
  ["an unsigned (alg: none) token", (r) =>
    r.set("Authorization", bearer(`${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: randomUUID() })}.`))],
  ["a token passed only in the query string", (r) => r.query({ token: signToken({ sub: randomUUID() }) })],
  ["a user id header instead of a token", (r) => r.set("X-User-Id", randomUUID())],
];

describe("authentication on every readings endpoint", () => {
  it.each(endpoints)("%s refuses bad credentials with 401 and never queries readings", async (_name, call) => {
    const victim = makeActor("Victim");
    seedReading(victim);
    const before = readingStore.snapshot();

    for (const [label, tamper] of badCredentials) {
      const res = await tamper(call(apiFor(undefined)));

      expect(res.status, label).toBe(401);
      expectErrorEnvelope(res.body);
      expectNoInternals(res.body);
      expect((res.body as { data?: unknown }).data).toBeUndefined();
    }

    for (const fn of Object.values(fakePrisma.reading)) {
      expect(fn).not.toHaveBeenCalled();
    }
    expect(readingStore.snapshot()).toBe(before);
  });

  it("accepts the same credentials when they are valid", async () => {
    const alice = makeActor("Alice");
    const token = signToken({ sub: alice.user.id });

    const res = await apiFor(token).list();

    expectSuccess(res);
  });
});

describe("cross-user access", () => {
  // Alice owns a reading with distinctive content; Bob is the attacker.
  const arrange = () => {
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    const secret = seedReading(alice, { date: "2025-07-04", slot: "AFTER_DINNER", value: 173 });
    return { alice, bob, secret };
  };

  const expectNoLeak = (body: unknown, alice: { user: { id: string; email: string } }) => {
    const text = JSON.stringify(body);
    expect(text).not.toContain(alice.user.id);
    expect(text).not.toContain(alice.user.email);
    expect(text).not.toContain("2025-07-04");
    expect(text).not.toContain("AFTER_DINNER");
    expect(text).not.toMatch(/"value"\s*:/);
  };

  it("GET: reading someone else's reading looks exactly like reading a missing one", async () => {
    const { alice, bob, secret } = arrange();

    const crossUser = await bob.api.get(secret.id);
    const missing = await bob.api.get(randomId());

    expectNotFound(crossUser);
    expectIndistinguishable(crossUser, missing);
    expectNoLeak(crossUser.body, alice);
  });

  it("PATCH: cannot modify someone else's reading, and gets the same answer as for a missing one", async () => {
    const { alice, bob, secret } = arrange();
    const before = readingStore.snapshot();

    const crossUser = await bob.api.update(secret.id, { value: 55 });
    const missing = await bob.api.update(randomId(), { value: 55 });

    expectNotFound(crossUser);
    expectIndistinguishable(crossUser, missing);
    expectNoLeak(crossUser.body, alice);
    expect(readingStore.snapshot()).toBe(before);
  });

  it("PATCH: a colliding update is not a way to probe someone else's slots", async () => {
    const { alice, bob, secret } = arrange();
    // The target slot is free for Bob and taken for Alice; the answer must not
    // be a 409 that hints at her data, and nothing may change.
    seedReading(bob, { date: "2025-07-04", slot: "MORNING" });
    const before = readingStore.snapshot();

    const res = await bob.api.update(secret.id, { slot: "MORNING" });

    expectNotFound(res);
    expectNoLeak(res.body, alice);
    expect(readingStore.snapshot()).toBe(before);
  });

  it("DELETE: cannot delete someone else's reading, and gets the same answer as for a missing one", async () => {
    const { alice, bob, secret } = arrange();

    const crossUser = await bob.api.remove(secret.id);
    const missing = await bob.api.remove(randomId());

    expectNotFound(crossUser);
    expectIndistinguishable(crossUser, missing);
    expectNoLeak(crossUser.body, alice);
    expect(readingStore.byId(secret.id)).toBeDefined();
  });

  it("GET /: never lists someone else's readings", async () => {
    const { alice, bob, secret } = arrange();
    seedReading(bob, { date: "2025-07-05", value: 88 });

    const res = await bob.api.list();

    expectSuccess(res);
    const ids = readingsFrom(res.body).map((r) => r.id);
    expect(ids).not.toContain(secret.id);
    expect(paginationFrom(res.body).total).toBe(1);
    // Bob legitimately sees his own values, so look for Alice's specifics.
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(alice.user.id);
    expect(text).not.toContain(alice.user.email);
    expect(text).not.toContain("2025-07-04");
    expect(text).not.toMatch(/"value"\s*:\s*173/);
  });

  it("leaves the owner's data fully intact after a barrage of attempts", async () => {
    const { bob, secret } = arrange();
    const original = JSON.stringify(readingStore.byId(secret.id));

    // Each request is well-formed, so it reaches the ownership check.
    expectNotFound(await bob.api.get(secret.id));
    expectNotFound(await bob.api.update(secret.id, { value: 50, slot: "MORNING", date: "2025-01-01" }));
    expectNotFound(await bob.api.remove(secret.id));
    expectBadRequest(await bob.api.create(validReading({ id: secret.id, value: 50 })));

    expect(JSON.stringify(readingStore.byId(secret.id))).toBe(original);
    expect(readingStore.all()).toHaveLength(1);
  });

  it("does not let case or path variants of an id slip past the ownership check", async () => {
    const { bob, secret } = arrange();

    // Postgres compares uuids case-insensitively, so these reach the database
    // as valid ids and must still be refused as someone else's.
    expectNotFound(await bob.api.get(secret.id.toUpperCase()));
    expectNotFound(await bob.api.raw().get(`/api/readings/${secret.id}/`));
    // Anything that is not a well-formed uuid never reaches the database.
    for (const variant of [` ${secret.id}`, `${secret.id} `, `${secret.id}/`]) {
      const res = await bob.api.get(variant);
      expectBadRequest(res);
      expect(JSON.stringify(res.body)).not.toMatch(/"value"\s*:\s*173/);
    }
  });
});

describe("a valid token whose user no longer exists", () => {
  // JWTs outlive accounts (7 days) and readings go with the account.
  const scenarios: Array<[string, () => { token: string; readingId: string }]> = [
    [
      "an account that was deleted",
      () => {
        const gone = makeActor("Gone");
        const row = seedReading(gone);
        deleteAccount(gone);
        return { token: gone.token, readingId: row.id };
      },
    ],
    [
      "a subject that never existed",
      () => ({ token: signToken({ sub: randomUUID() }), readingId: randomUUID() }),
    ],
  ];

  describe.each(scenarios)("%s", (_label, arrange) => {
    it("create answers 401 'Authentication required.' and writes nothing", async () => {
      const { token } = arrange();
      const survivor = makeActor("Survivor");
      seedReading(survivor, { value: 144 });
      const before = readingStore.snapshot();

      const res = await apiFor(token).create(validReading({ slot: "AFTER_LUNCH" }));

      expect(res.status).toBe(401);
      expect(res.body).toEqual({ success: false, message: AUTH_REQUIRED });
      expect(readingStore.snapshot()).toBe(before);
    });

    it("list answers 200 with an empty list, never someone else's data", async () => {
      const { token } = arrange();
      const survivor = makeActor("Survivor");
      seedReading(survivor, { value: 144 });

      const res = await apiFor(token).list();

      expectSuccess(res);
      expect(readingsFrom(res.body)).toEqual([]);
      expect(paginationFrom(res.body)).toEqual({ total: 0, limit: 50, offset: 0 });
      expect(JSON.stringify(res.body)).not.toMatch(/144/);
    });

    it.each(["get", "update", "delete"] as const)("%s answers 404", async (op) => {
      const { token, readingId } = arrange();
      const api = apiFor(token);
      const before = readingStore.snapshot();

      const res =
        op === "get" ? await api.get(readingId)
        : op === "update" ? await api.update(readingId, { value: 130 })
        : await api.remove(readingId);

      expectNotFound(res);
      expectNoInternals(res.body);
      expect(readingStore.snapshot()).toBe(before);
    });
  });
});

describe("tokens are not a route to other accounts", () => {
  it("a token's sub — not any readable claim — decides the owner", async () => {
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(bob, { value: 222 });
    // Claims like userId/id/email are attacker-controlled data inside a token
    // that is still signed by the server; only `sub` may be trusted.
    const token = signToken({ sub: alice.user.id, userId: bob.user.id, id: bob.user.id, email: bob.user.email });

    const res = await apiFor(token).list();

    expectSuccess(res);
    expect(readingsFrom(res.body)).toEqual([]);
  });

  it("a token signed with the wrong secret is refused even for a real account", async () => {
    const alice = makeActor("Alice");
    const forged = jwt.sign({ sub: alice.user.id }, JWT_SECRET + "x");

    const res = await apiFor(forged).list();

    expect(res.status).toBe(401);
  });
});
