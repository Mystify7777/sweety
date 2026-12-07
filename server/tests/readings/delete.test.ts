import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  expectNotFound,
  makeActor,
  readingFrom,
  readingStore,
  seedReading,
  validReading,
} from "./support.js";

describe("DELETE /api/readings/:id", () => {
  it("deletes the caller's own reading and answers 200 with its id", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);

    const res = await alice.api.remove(row.id);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, message: expect.any(String), data: { id: row.id } });
    expect(readingStore.byId(row.id)).toBeUndefined();
  });

  it("makes the reading unreachable afterwards", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);

    await alice.api.remove(row.id);

    expectNotFound(await alice.api.get(row.id));
  });

  it("answers 404 when deleting the same reading twice", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);

    await alice.api.remove(row.id);
    const second = await alice.api.remove(row.id);

    expectNotFound(second);
  });

  it("frees the date and slot for a new reading", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { slot: "AFTER_LUNCH", value: 130 });

    await alice.api.remove(row.id);
    const res = await alice.api.create(validReading({ slot: "AFTER_LUNCH", value: 160 }));

    expect(res.status).toBe(201);
    expect(readingFrom(res.body).value).toBe(160);
  });

  it("deletes only the targeted reading", async () => {
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    const doomed = seedReading(alice, { slot: "MORNING" });
    const sibling = seedReading(alice, { slot: "AFTER_LUNCH" });
    const others = seedReading(bob, { slot: "MORNING" });

    await alice.api.remove(doomed.id);

    expect(readingStore.byId(sibling.id)).toBeDefined();
    expect(readingStore.byId(others.id)).toBeDefined();
    expect(readingStore.all()).toHaveLength(2);
  });

  it("answers 404 for a reading that never existed", async () => {
    const alice = makeActor("Alice");

    expectNotFound(await alice.api.remove(randomUUID()));
  });
});
