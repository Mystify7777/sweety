import { describe, expect, it } from "vitest";

import { makeKnownRequestError } from "../helpers/fake-readings.js";
import {
  SLOTS,
  expectErrorEnvelope,
  expectNoInternals,
  expectNoServerError,
  expectNotFound,
  expectSlotsUnique,
  makeActor,
  readingStore,
  seedReading,
  statuses,
  validReading,
} from "./support.js";

/**
 * Races are made deterministic with the fake's tools (see fake-readings.ts):
 * `gateReads(n)` holds the first n reads until all have arrived, which forces
 * the "both requests checked, then both wrote" interleaving that breaks
 * check-then-insert code; `beforeNextWrite` lets another client change the
 * data in the gap between a handler's read and its write. The assertions only
 * describe the outcome, so they hold however the handler is built. The fake
 * cannot model real transaction isolation: that needs a real PostgreSQL.
 */

describe("concurrent creates", () => {
  it("lets exactly one of two simultaneous requests for the same slot win", async () => {
    const alice = makeActor("Alice");
    readingStore.gateReads(2);

    const results = await Promise.all([
      alice.api.create(validReading({ value: 111 })),
      alice.api.create(validReading({ value: 222 })),
    ]);

    expect(statuses(results)).toEqual([201, 409]);
    expect(readingStore.forUser(alice.user.id)).toHaveLength(1);
    const loser = results.find((r) => r.status === 409)!;
    expectErrorEnvelope(loser.body);
    expectNoInternals(loser.body);
  });

  it("holds when many requests race, with no server errors", async () => {
    const alice = makeActor("Alice");

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => alice.api.create(validReading({ value: 100 + i }))),
    );

    expect(statuses(results)).toEqual([201, ...Array(9).fill(409)]);
    expect(readingStore.forUser(alice.user.id)).toHaveLength(1);
    expectSlotsUnique();
  });

  it("answers 409, not 500, when the database reports a conflict the handler did not predict", async () => {
    const alice = makeActor("Alice");
    // The slot is free as far as any pre-check can tell, but a concurrent
    // insert wins before ours lands.
    readingStore.failNext("create", await makeKnownRequestError("P2002", "Unique constraint failed", {
      modelName: "Reading",
      target: ["userId", "date", "slot"],
    }));

    const res = await alice.api.create(validReading());

    expect(res.status).toBe(409);
    expectErrorEnvelope(res.body);
    expectNoInternals(res.body);
    expect(readingStore.all()).toHaveLength(0);
  });

  it("does not make different users conflict with each other", async () => {
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    readingStore.gateReads(2);

    const results = await Promise.all([alice.api.create(validReading()), bob.api.create(validReading())]);

    expect(statuses(results)).toEqual([201, 201]);
  });

  it("does not make different slots conflict with each other", async () => {
    const alice = makeActor("Alice");
    readingStore.gateReads(SLOTS.length);

    const results = await Promise.all(SLOTS.map((slot) => alice.api.create(validReading({ slot }))));

    expect(statuses(results)).toEqual([201, 201, 201, 201]);
    expectSlotsUnique();
  });
});

describe("concurrent updates", () => {
  it("lets exactly one of two readings move into the same free slot", async () => {
    const alice = makeActor("Alice");
    const first = seedReading(alice, { slot: "MORNING" });
    const second = seedReading(alice, { slot: "AFTER_LUNCH" });
    readingStore.gateReads(2);

    const results = await Promise.all([
      alice.api.update(first.id, { slot: "AFTER_DINNER" }),
      alice.api.update(second.id, { slot: "AFTER_DINNER" }),
    ]);

    expect(statuses(results)).toEqual([200, 409]);
    expectSlotsUnique();
    expect(readingStore.forUser(alice.user.id).filter((r) => r.slot === "AFTER_DINNER")).toHaveLength(1);
  });

  it("answers 409, not 500, when an update collides with a row that appeared meanwhile", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { slot: "MORNING", value: 120 });
    readingStore.beforeNextWrite(() => {
      seedReading(alice, { slot: "AFTER_LUNCH", value: 90 }); // another client got there first
    });

    const res = await alice.api.update(row.id, { slot: "AFTER_LUNCH" });

    expect(res.status).toBe(409);
    expectNoInternals(res.body);
    expect(readingStore.byId(row.id)?.slot).toBe("MORNING");
    expectSlotsUnique();
  });

  it("answers 404, not 500, when the reading is deleted between the read and the write", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);
    readingStore.beforeNextWrite(() => readingStore.remove(row.id));

    const res = await alice.api.update(row.id, { value: 140 });

    expectNotFound(res);
    expectNoInternals(res.body);
    expect(readingStore.all()).toHaveLength(0);
  });
});

describe("concurrent deletes", () => {
  it("lets exactly one of two simultaneous deletes succeed and answers the other 404", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);
    readingStore.gateReads(2);

    const results = await Promise.all([alice.api.remove(row.id), alice.api.remove(row.id)]);

    expect(statuses(results)).toEqual([200, 404]);
    expectNotFound(results.find((r) => r.status === 404)!);
    expect(readingStore.all()).toHaveLength(0);
  });

  it("answers 404, not 500, when the reading disappears between the read and the write", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);
    readingStore.beforeNextWrite(() => readingStore.remove(row.id));

    const res = await alice.api.remove(row.id);

    expectNotFound(res);
    expectNoInternals(res.body);
  });

  it("stays consistent when an update and a delete race for the same reading", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { value: 120 });
    readingStore.gateReads(2);

    const [updated, deleted] = await Promise.all([
      alice.api.update(row.id, { value: 150 }),
      alice.api.remove(row.id),
    ]);

    // Whatever the order, the delete finds the row (before or after the
    // update) and the update either lands first or finds nothing.
    expect(deleted.status).toBe(200);
    expect([200, 404]).toContain(updated.status);
    if (updated.status === 404) expectNotFound(updated);
    // The delete must not be undone.
    expect(readingStore.byId(row.id)).toBeUndefined();
  });
});

describe("a create racing a delete of the slot it wants", () => {
  it("never produces a server error and never leaves two rows in the slot", async () => {
    const alice = makeActor("Alice");
    const old = seedReading(alice, { slot: "MORNING", value: 100 });
    readingStore.gateReads(2);

    const [created, deleted] = await Promise.all([
      alice.api.create(validReading({ slot: "MORNING", value: 150 })),
      alice.api.remove(old.id),
    ]);

    expectNoServerError(created);
    expect(deleted.status).toBe(200);
    expect([201, 409]).toContain(created.status);
    expectSlotsUnique();
  });
});
