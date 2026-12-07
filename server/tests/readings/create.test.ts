import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { expectNoSecrets } from "../helpers/auth.js";
import {
  SLOTS,
  dateOf,
  expectBadRequest,
  expectErrorEnvelope,
  expectNoInternals,
  expectPublicReading,
  expectSuccess,
  makeActor,
  readingFrom,
  readingStore,
  seedReading,
  validReading,
} from "./support.js";

describe("POST /api/readings", () => {
  it("creates a reading owned by the authenticated user", async () => {
    const alice = makeActor("Alice");

    const res = await alice.api.create(validReading({ value: 134 }));

    expectSuccess(res, 201);
    const reading = readingFrom(res.body);
    expectPublicReading(reading);
    expect(reading).toMatchObject({ slot: "MORNING", value: 134 });
    expect(dateOf(reading)).toBe("2025-03-01");

    const stored = readingStore.byId(reading.id as string);
    expect(stored).toMatchObject({ userId: alice.user.id, slot: "MORNING", value: 134 });
    expect(stored?.date.toISOString()).toBe("2025-03-01T00:00:00.000Z");
    expect(readingStore.all()).toHaveLength(1);
  });

  it.each(SLOTS)("accepts the %s slot", async (slot) => {
    const alice = makeActor("Alice");

    const res = await alice.api.create(validReading({ slot }));

    expectSuccess(res, 201);
    expect(readingFrom(res.body).slot).toBe(slot);
  });

  it("lets one user log all four slots on the same day", async () => {
    const alice = makeActor("Alice");

    for (const slot of SLOTS) {
      expect((await alice.api.create(validReading({ slot }))).status).toBe(201);
    }

    expect(readingStore.forUser(alice.user.id)).toHaveLength(4);
  });

  it("lets one user log the same slot on different days", async () => {
    const alice = makeActor("Alice");

    expect((await alice.api.create(validReading({ date: "2025-03-01" }))).status).toBe(201);
    expect((await alice.api.create(validReading({ date: "2025-03-02" }))).status).toBe(201);
  });

  it("never exposes owner credentials or the owner id in the response", async () => {
    const alice = makeActor("Alice");

    const res = await alice.api.create(validReading());

    expect(res.status).toBe(201);
    expectNoSecrets(res.body, alice.user.passwordHash);
    expect(JSON.stringify(res.body)).not.toContain(alice.user.id);
  });

  describe("duplicate slot", () => {
    it("answers 409 and keeps the original reading untouched", async () => {
      const alice = makeActor("Alice");
      const original = seedReading(alice, { value: 110 });
      const before = readingStore.snapshot();

      const res = await alice.api.create(validReading({ value: 150 }));

      expect(res.status).toBe(409);
      expectErrorEnvelope(res.body);
      expectNoInternals(res.body);
      expect(readingStore.snapshot()).toBe(before);
      expect(readingStore.byId(original.id)?.value).toBe(110);
    });

    it("applies per user: another user's reading never blocks yours", async () => {
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");
      seedReading(alice);

      const res = await bob.api.create(validReading());

      // A 409 here would tell Bob that Alice has a reading for that slot.
      expect(res.status).toBe(201);
      expect(readingStore.forUser(bob.user.id)).toHaveLength(1);
      expect(readingStore.forUser(alice.user.id)).toHaveLength(1);
    });
  });

  describe("client-supplied identity and server-controlled fields", () => {
    it.each([
      ["userId", (bob: string) => ({ userId: bob })],
      ["a nested user connect", (bob: string) => ({ user: { connect: { id: bob } } })],
      ["id", () => ({ id: randomUUID() })],
      ["createdAt and updatedAt", () => ({ createdAt: "2001-01-01T00:00:00.000Z", updatedAt: "2001-01-01T00:00:00.000Z" })],
      ["admin and credential fields", () => ({ isAdmin: true, passwordHash: "x", note: "n" })],
    ])("rejects %s in the body and stores nothing", async (_label, extra) => {
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");

      const res = await alice.api.create(validReading(extra(bob.user.id)));

      expectBadRequest(res);
      expect(readingStore.all()).toHaveLength(0);
    });

    it("never takes the owner from the query string or a header", async () => {
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");

      const res = await alice.api
        .raw()
        .post(`/api/readings?userId=${bob.user.id}`)
        .set("X-User-Id", bob.user.id)
        .send(validReading());

      expect(res.status).toBe(201);
      expect(readingStore.forUser(bob.user.id)).toHaveLength(0);
      expect(readingStore.forUser(alice.user.id)).toHaveLength(1);
    });

    it("cannot overwrite someone else's reading by supplying its id", async () => {
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");
      const target = seedReading(alice, { value: 99 });
      const aliceRowBefore = JSON.stringify(readingStore.byId(target.id));

      const res = await bob.api.create(validReading({ id: target.id, value: 250, slot: "AFTER_DINNER" }));

      expectBadRequest(res);
      expect(JSON.stringify(readingStore.byId(target.id))).toBe(aliceRowBefore);
      expect(readingStore.all()).toHaveLength(1);
      // ...and the response does not point at her.
      expect(JSON.stringify(res.body)).not.toContain(alice.user.id);
    });
  });
});
