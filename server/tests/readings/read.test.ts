import { describe, expect, it } from "vitest";

import { expectNoSecrets } from "../helpers/auth.js";
import {
  dateOf,
  expectBadRequest,
  expectNoInternals,
  expectNotFound,
  expectPublicReading,
  expectSuccess,
  makeActor,
  paginationFrom,
  randomId,
  readingFrom,
  readingsFrom,
  seedReading,
  validReading,
  type Actor,
} from "./support.js";

describe("GET /api/readings/:id", () => {
  it("returns one of the caller's own readings", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { date: "2025-04-12", slot: "AFTER_DINNER", value: 143 });

    const res = await alice.api.get(row.id);

    expectSuccess(res);
    const reading = readingFrom(res.body);
    expectPublicReading(reading);
    expect(reading).toMatchObject({ id: row.id, slot: "AFTER_DINNER", value: 143 });
    expect(dateOf(reading)).toBe("2025-04-12");
  });

  it("never exposes owner credentials", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);

    const res = await alice.api.get(row.id);

    expect(res.status).toBe(200);
    expectNoSecrets(res.body, alice.user.passwordHash);
    expectNoInternals(res.body);
    expect(JSON.stringify(res.body)).not.toContain(alice.user.id);
  });

  it("answers 404 for an unknown id", async () => {
    const alice = makeActor("Alice");

    expectNotFound(await alice.api.get(randomId()));
  });
});

describe("GET /api/readings", () => {
  it("returns an empty list, with pagination, for a user with no readings", async () => {
    const alice = makeActor("Alice");

    const res = await alice.api.list();

    expectSuccess(res);
    expect(readingsFrom(res.body)).toEqual([]);
    expect(paginationFrom(res.body)).toEqual({ total: 0, limit: 50, offset: 0 });
  });

  it("returns every reading the caller owns, each with only the public fields", async () => {
    const alice = makeActor("Alice");
    const a = seedReading(alice, { date: "2025-03-01", slot: "MORNING", value: 101 });
    const b = seedReading(alice, { date: "2025-03-01", slot: "AFTER_LUNCH", value: 102 });
    const c = seedReading(alice, { date: "2025-03-02", slot: "MORNING", value: 103 });

    const res = await alice.api.list();

    expectSuccess(res);
    const readings = readingsFrom(res.body);
    expect(readings.map((r) => r.id).sort()).toEqual([a.id, b.id, c.id].sort());
    readings.forEach(expectPublicReading);
    expect(readings.find((r) => r.id === c.id)).toMatchObject({ value: 103, slot: "MORNING" });
    expect(dateOf(readings.find((r) => r.id === c.id)!)).toBe("2025-03-02");
    expect(paginationFrom(res.body).total).toBe(3);
  });

  it("never includes another user's readings, even for the same date and slot", async () => {
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    const mine = seedReading(alice, { value: 111 });
    const theirs = seedReading(bob, { value: 222 });

    const res = await alice.api.list();

    expect(readingsFrom(res.body).map((r) => r.id)).toEqual([mine.id]);
    expect(paginationFrom(res.body).total).toBe(1);
    expect(JSON.stringify(res.body)).not.toContain(theirs.id);
    expect(JSON.stringify(res.body)).not.toContain(bob.user.id);
  });

  it("ignores an identity supplied in a header", async () => {
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    const mine = seedReading(alice, { value: 111 });
    seedReading(bob, { value: 222 });

    const res = await alice.api
      .raw()
      .get("/api/readings")
      .set("X-User-Id", bob.user.id)
      .set("X-Forwarded-User", bob.user.id);

    expectSuccess(res);
    expect(readingsFrom(res.body).map((r) => r.id)).toEqual([mine.id]);
  });

  it.each([
    ["userId", (bob: Actor) => `userId=${bob.user.id}`],
    ["user", (bob: Actor) => `user=${bob.user.id}`],
    ["email", (bob: Actor) => `email=${bob.user.email}`],
  ])("rejects an identity claimed in the query string (%s) instead of acting on it", async (_name, query) => {
    const alice = makeActor("Alice");
    const bob = makeActor("Bob");
    seedReading(alice, { value: 111 });
    seedReading(bob, { value: 222 });

    const res = await alice.api.raw().get(`/api/readings?${query(bob)}`);

    expectBadRequest(res);
    expect(JSON.stringify(res.body)).not.toContain(bob.user.id);
  });

  it("never exposes owner credentials", async () => {
    const alice = makeActor("Alice");
    seedReading(alice);

    const res = await alice.api.list();

    expectNoSecrets(res.body, alice.user.passwordHash);
    expectNoInternals(res.body);
  });
});

describe("caching: personal health data is never stored", () => {
  it("sends Cache-Control: no-store on every endpoint, success or failure", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);
    const calls: Array<[string, number, { status: number; headers: Record<string, unknown> }]> = [
      ["create", 201, await alice.api.create(validReading({ date: "2025-03-02" }))],
      ["create", 400, await alice.api.create({})],
      ["create", 409, await alice.api.create(validReading())],
      ["list", 200, await alice.api.list()],
      ["list", 400, await alice.api.list({ limit: 0 })],
      ["get", 200, await alice.api.get(row.id)],
      ["get", 400, await alice.api.get("not-a-uuid")],
      ["get", 404, await alice.api.get(randomId())],
      ["update", 200, await alice.api.update(row.id, { value: 130 })],
      ["update", 404, await alice.api.update(randomId(), { value: 130 })],
      ["delete", 200, await alice.api.remove(row.id)],
      ["delete", 404, await alice.api.remove(row.id)],
    ];

    for (const [name, status, res] of calls) {
      expect(res.status, `${name} ${status}`).toBe(status);
      expect(res.headers["cache-control"], `${name} ${status}`).toMatch(/no-store/);
    }
  });
});
