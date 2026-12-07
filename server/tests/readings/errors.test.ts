import { describe, expect, it } from "vitest";

import { makeKnownRequestError } from "../helpers/fake-readings.js";
import {
  apiFor,
  expectErrorEnvelope,
  expectNoInternals,
  makeActor,
  randomId,
  readingStore,
  seedReading,
  validReading,
} from "./support.js";

/**
 * When the database misbehaves the client must learn nothing about it: no
 * connection string, no SQL, no Prisma error code, no stack. The shared error
 * handler already hides 500s; these tests make sure the readings handlers do
 * not bypass it by replying with `error.message` themselves.
 */

const SECRET_TEXT =
  "connect ECONNREFUSED postgresql://sweety_admin:hunter2@db.internal:5432/sweety (SELECT * FROM \"Reading\")";

type Call = (api: ReturnType<typeof apiFor>, id: string) => import("supertest").Test;

const calls: Array<[string, Call]> = [
  ["create", (api) => api.create(validReading())],
  ["list", (api) => api.list()],
  ["get", (api, id) => api.get(id)],
  ["update", (api, id) => api.update(id, { value: 140 })],
  ["delete", (api, id) => api.remove(id)],
];

describe.each(calls)("database failure on %s", (_name, call) => {
  const expectSanitized = (res: { status: number; body: unknown }) => {
    expect(res.status).toBe(500);
    expectErrorEnvelope(res.body);
    expect(res.body).toEqual({ success: false, message: "Internal server error." });
    expectNoInternals(res.body);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("sweety_admin");
    expect(text).not.toContain("ECONNREFUSED");
    expect(text).not.toContain("SELECT");
  };

  it("returns a generic 500 when the database is unreachable", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);
    readingStore.failReads(new Error(SECRET_TEXT));
    readingStore.failWrites(new Error(SECRET_TEXT));
    const before = readingStore.snapshot();

    const res = await call(alice.api, row.id);

    expectSanitized(res);
    expect(readingStore.snapshot()).toBe(before);
  });

  it("returns a generic 500 for an unrecognised Prisma error", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);
    const odd = await makeKnownRequestError("P2024", SECRET_TEXT, { modelName: "Reading", secret: "hunter2" });
    readingStore.failReads(odd);
    readingStore.failWrites(odd);

    expectSanitized(await call(alice.api, row.id));
  });

  it("returns a generic 500 when something throws a non-Error value", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice);
    readingStore.failReads(("raw string: " + SECRET_TEXT) as unknown as Error);
    readingStore.failWrites(("raw string: " + SECRET_TEXT) as unknown as Error);

    expectSanitized(await call(alice.api, row.id));
  });
});

describe("error responses for missing and conflicting readings", () => {
  it("carry no database vocabulary", async () => {
    const alice = makeActor("Alice");
    seedReading(alice);

    const missing = await alice.api.get(randomId());
    const conflict = await alice.api.create(validReading());
    const invalid = await alice.api.create(validReading({ value: 5 }));

    expect(conflict.status).toBe(409);
    for (const res of [missing, conflict, invalid]) expectNoInternals(res.body);
  });
});
