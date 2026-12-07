import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { expectNoSecrets } from "../helpers/auth.js";
import {
  dateOf,
  expectBadRequest,
  expectErrorEnvelope,
  expectNoInternals,
  expectNotFound,
  expectPublicReading,
  expectSuccess,
  makeActor,
  readingFrom,
  readingStore,
  seedReading,
  validReading,
} from "./support.js";

describe("PATCH /api/readings/:id", () => {
  it("updates the value of the caller's own reading", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { value: 120 });

    const res = await alice.api.update(row.id, { value: 175 });

    expectSuccess(res);
    const reading = readingFrom(res.body);
    expectPublicReading(reading);
    expect(reading).toMatchObject({ id: row.id, value: 175 });
    expect(readingStore.byId(row.id)).toMatchObject({ userId: alice.user.id, value: 175 });
  });

  it("can change the slot and the date", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { date: "2025-03-01", slot: "MORNING" });

    const res = await alice.api.update(row.id, { date: "2025-03-05", slot: "AFTER_DINNER" });

    expectSuccess(res);
    expect(dateOf(readingFrom(res.body))).toBe("2025-03-05");
    const stored = readingStore.byId(row.id)!;
    expect(stored.slot).toBe("AFTER_DINNER");
    expect(stored.date.toISOString()).toBe("2025-03-05T00:00:00.000Z");
  });

  it("leaves fields that were not sent unchanged", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { date: "2025-03-01", slot: "AFTER_LUNCH", value: 120 });

    const res = await alice.api.update(row.id, { value: 100 });

    expectSuccess(res);
    expect(readingStore.byId(row.id)).toMatchObject({ slot: "AFTER_LUNCH", value: 100 });
    expect(readingStore.byId(row.id)?.date.toISOString()).toBe("2025-03-01T00:00:00.000Z");
  });

  it("moves updatedAt forward and keeps createdAt", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);

    const res = await alice.api.update(row.id, { value: 130 });

    expectSuccess(res);
    const stored = readingStore.byId(row.id)!;
    expect(stored.createdAt.getTime()).toBe(row.createdAt.getTime());
    expect(stored.updatedAt.getTime()).toBeGreaterThanOrEqual(row.updatedAt.getTime());
  });

  it("does not treat a reading as conflicting with itself", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { slot: "MORNING", value: 120 });

    // Re-sending its own date and slot is not a duplicate.
    const res = await alice.api.update(row.id, { date: "2025-03-01", slot: "MORNING", value: 121 });

    expectSuccess(res);
    expect(readingStore.byId(row.id)?.value).toBe(121);
  });

  it("answers 409 when the new date and slot belong to another of the caller's readings", async () => {
    const alice = makeActor("Alice");
    const taken = seedReading(alice, { slot: "MORNING", value: 100 });
    const moving = seedReading(alice, { slot: "AFTER_LUNCH", value: 150 });
    const before = readingStore.snapshot();

    const res = await alice.api.update(moving.id, { slot: "MORNING" });

    expect(res.status).toBe(409);
    expectErrorEnvelope(res.body);
    expectNoInternals(res.body);
    expect(readingStore.snapshot()).toBe(before);
    expect(readingStore.byId(taken.id)?.value).toBe(100);
  });

  it("allows moving into a slot that only another user occupies", async () => {
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(bob, { slot: "MORNING" });
    const mine = seedReading(alice, { slot: "AFTER_LUNCH" });

    const res = await alice.api.update(mine.id, { slot: "MORNING" });

    expectSuccess(res);
  });

  it("never exposes owner credentials or the owner id", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);

    const res = await alice.api.update(row.id, { value: 130 });

    expectNoSecrets(res.body, alice.user.passwordHash);
    expect(JSON.stringify(res.body)).not.toContain(alice.user.id);
  });

  describe("client-supplied identity and server-controlled fields", () => {
    it.each([
      ["userId", (bob: string) => ({ userId: bob })],
      ["a nested user connect", (bob: string) => ({ user: { connect: { id: bob } } })],
      ["id", () => ({ id: randomUUID() })],
      ["createdAt", () => ({ createdAt: "2001-01-01T00:00:00.000Z" })],
    ])("rejects %s in the body and changes nothing", async (_label, extra) => {
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");
      const row = seedReading(alice, { value: 120 });
      const before = readingStore.snapshot();

      const res = await alice.api.update(row.id, { value: 130, ...extra(bob.user.id) });

      expectBadRequest(res);
      expect(readingStore.snapshot()).toBe(before);
      expect(readingStore.forUser(bob.user.id)).toHaveLength(0);
    });

    it("ignores an owner id supplied in the query string", async () => {
      const alice = makeActor("Alice");
      const bob = makeActor("Bob");
      const theirs = seedReading(bob, { value: 200 });

      const res = await alice.api
        .raw()
        .patch(`/api/readings/${theirs.id}?userId=${bob.user.id}`)
        .send({ value: 100 });

      expectNotFound(res);
      expect(readingStore.byId(theirs.id)?.value).toBe(200);
    });
  });

  it("answers 404 for a reading that does not exist", async () => {
    const alice = makeActor("Alice");

    const res = await alice.api.update(randomUUID(), validReading({ value: 130 }));

    expectNotFound(res);
  });
});
