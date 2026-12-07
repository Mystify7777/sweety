import { describe, expect, it } from "vitest";

import {
  VALUE_LIMITS,
  expectBadRequest,
  expectNoInternals,
  expectNotFound,
  expectSuccess,
  makeActor,
  randomId,
  readingFrom,
  readingStore,
  seedReading,
  validReading,
  type Actor,
  type Row,
} from "./support.js";

/**
 * Create and update share one set of field rules, so each invalid input is
 * run against both. A rejected request must also change nothing.
 */
const targets = [
  {
    name: "create",
    arrange: (_actor: Actor) => null,
    submit: (actor: Actor, _existing: Row | null, changes: Record<string, unknown>) =>
      actor.api.create(validReading(changes)),
  },
  {
    name: "update",
    arrange: (actor: Actor): Row | null => seedReading(actor, { slot: "AFTER_LUNCH", value: 140 }),
    submit: (actor: Actor, existing: Row | null, changes: Record<string, unknown>) =>
      actor.api.update(existing!.id, changes),
  },
] as const;

const invalidValues: Array<[string, unknown]> = [
  ["zero", 0],
  ["a negative number", -120],
  ["a fraction", 120.5],
  ["a numeric string", "120"],
  ["a word", "abc"],
  ["an empty string", ""],
  ["null", null],
  ["a boolean", true],
  ["an array", [120]],
  ["an operator object", { gt: 0 }],
  ["a number past int32 (would overflow the column)", 2_147_483_648],
  ["an absurdly large number", 1e21],
];

const invalidSlots: Array<[string, unknown]> = [
  ["lowercase", "morning"],
  ["mixed case", "Morning"],
  ["a made-up slot", "NIGHT"],
  ["a hyphenated name", "AFTER-LUNCH"],
  ["an empty string", ""],
  ["null", null],
  ["a number", 1],
  ["an array", ["MORNING"]],
  ["an operator object", { equals: "MORNING" }],
];

const invalidDates: Array<[string, unknown]> = [
  ["an empty string", ""],
  ["null", null],
  ["a number", 20250301],
  ["unpadded parts", "2025-3-1"],
  ["US format", "03/01/2025"],
  ["slashes", "2025/03/01"],
  ["day-first format", "01-03-2025"],
  ["compact digits", "20250301"],
  ["prose", "March 1st 2025"],
  ["month 13", "2025-13-01"],
  ["month 00", "2025-00-10"],
  ["Feb 30", "2025-02-30"],
  ["Feb 29 in a non-leap year", "2025-02-29"],
  ["April 31", "2025-04-31"],
  ["day 32", "2025-03-32"],
  ["a trailing T", "2025-03-01T"],
  ["surrounding whitespace", " 2025-03-01 "],
  ["the string NaN", "NaN"],
  ["an injection attempt", "2025-03-01'; DROP TABLE \"Reading\";--"],
  ["an array", ["2025-03-01"]],
  ["an object", { date: "2025-03-01" }],
  ["a very long string", "2025-03-01".padEnd(5000, "0")],
];

describe.each(targets)("field validation on $name", ({ arrange, submit }) => {
  const rejects = (label: string, field: string, value: unknown) =>
    it(`rejects ${field} as ${label} and changes nothing`, async () => {
      const alice = makeActor("Alice");
      const existing = arrange(alice);
      const before = readingStore.snapshot();

      const res = await submit(alice, existing, { [field]: value });

      expectBadRequest(res);
      expectNoInternals(res.body);
      expect(readingStore.snapshot()).toBe(before);
    });

  describe("value", () => {
    for (const [label, value] of invalidValues) rejects(label, "value", value);
  });
  describe("slot", () => {
    for (const [label, value] of invalidSlots) rejects(label, "slot", value);
  });
  describe("date", () => {
    for (const [label, value] of invalidDates) rejects(label, "date", value);
  });
});

describe(`value limits: ${VALUE_LIMITS.min}..${VALUE_LIMITS.max} inclusive`, () => {
  const { min, max } = VALUE_LIMITS;
  const cases: Array<[number, boolean]> = [
    [min - 1, false],
    [min, true],
    [max, true],
    [max + 1, false],
  ];

  it.each(cases)("create with %i is accepted: %s", async (value, accepted) => {
    const alice = makeActor("Alice");

    const res = await alice.api.create(validReading({ value }));

    if (accepted) {
      expectSuccess(res, 201);
      expect(readingFrom(res.body).value).toBe(value);
      expect(readingStore.forUser(alice.user.id).map((r) => r.value)).toEqual([value]);
    } else {
      expectBadRequest(res);
      expect(readingStore.all()).toHaveLength(0);
    }
  });

  it.each(cases)("update to %i is accepted: %s", async (value, accepted) => {
    const alice = makeActor("Alice");
    const existing = seedReading(alice, { value: 120 });

    const res = await alice.api.update(existing.id, { value });

    if (accepted) {
      expectSuccess(res);
      expect(readingFrom(res.body).value).toBe(value);
      expect(readingStore.byId(existing.id)?.value).toBe(value);
    } else {
      expectBadRequest(res);
      expect(readingStore.byId(existing.id)?.value).toBe(120);
    }
  });
});

describe("create: required fields and body shape", () => {
  it.each(["date", "slot", "value"])("rejects a body without %s", async (field) => {
    const alice = makeActor("Alice");
    const body: Record<string, unknown> = validReading();
    delete body[field];

    expectBadRequest(await alice.api.create(body));
    expect(readingStore.all()).toHaveLength(0);
  });

  it("rejects an empty object", async () => {
    const alice = makeActor("Alice");
    expectBadRequest(await alice.api.create({}));
    expect(readingStore.all()).toHaveLength(0);
  });

  it("rejects a request with no body at all", async () => {
    const alice = makeActor("Alice");
    expectBadRequest(await alice.api.raw().post());
    expect(readingStore.all()).toHaveLength(0);
  });

  it.each([
    ["an array", [validReading()]],
    ["an empty array", []],
  ])("rejects %s as the body", async (_label, body) => {
    const alice = makeActor("Alice");
    expectBadRequest(await alice.api.raw().post().send(body));
    expect(readingStore.all()).toHaveLength(0);
  });

  it.each([
    ["malformed JSON", "{ not json"],
    ["a JSON string", '"hello"'],
    ["a JSON null", "null"],
    ["a JSON number", "42"],
  ])("rejects %s with a 400", async (_label, raw) => {
    const alice = makeActor("Alice");
    const res = await alice.api.raw().post().set("Content-Type", "application/json").send(raw);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false });
    expectNoInternals(res.body);
    expect(readingStore.all()).toHaveLength(0);
  });

  it("does not read a JSON body sent as text/plain", async () => {
    const alice = makeActor("Alice");
    const res = await alice.api
      .raw()
      .post()
      .set("Content-Type", "text/plain")
      .send(JSON.stringify(validReading()));

    expectBadRequest(res);
    expect(readingStore.all()).toHaveLength(0);
  });

  it("refuses an oversized body with 413", async () => {
    const alice = makeActor("Alice");
    const res = await alice.api.create(validReading({ note: "x".repeat(20_000) }));

    expect(res.status).toBe(413);
    expect(readingStore.all()).toHaveLength(0);
  });

  it("rejects a prototype-pollution attempt without polluting", async () => {
    const alice = makeActor("Alice");
    const res = await alice.api
      .raw()
      .post()
      .set("Content-Type", "application/json")
      .send(`{"__proto__":{"polluted":true},"date":"2025-03-01","slot":"MORNING","value":120}`);

    expectBadRequest(res);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(readingStore.all()).toHaveLength(0);
  });
});

describe("update: bodies that change nothing", () => {
  it("rejects an empty update body", async () => {
    const alice = makeActor("Alice");
    const existing = seedReading(alice);
    const before = readingStore.snapshot();

    expectBadRequest(await alice.api.update(existing.id, {}));
    expect(readingStore.snapshot()).toBe(before);
  });

  it("rejects a request with no body", async () => {
    const alice = makeActor("Alice");
    const existing = seedReading(alice);
    const before = readingStore.snapshot();

    expectBadRequest(await alice.api.raw().patch(`/api/readings/${existing.id}`));
    expect(readingStore.snapshot()).toBe(before);
  });

  it("rejects a body that is not an object", async () => {
    const alice = makeActor("Alice");
    const existing = seedReading(alice);

    expectBadRequest(await alice.api.update(existing.id, [{ value: 130 }]));
    expect(readingStore.byId(existing.id)?.value).toBe(120);
  });
});

describe.each([
  ["get", (a: Actor, id: string) => a.api.get(id)],
  ["update", (a: Actor, id: string) => a.api.update(id, { value: 130 })],
  ["delete", (a: Actor, id: string) => a.api.remove(id)],
])("malformed :id on %s", (_name, call) => {
  const badIds: Array<[string, string]> = [
    ["a plain word", "abc"],
    ["a number", "123"],
    ["a UUID one character short", randomId().slice(0, -1)],
    ["a UUID with an extra character", `${randomId()}0`],
    ["a SQL injection string", "' OR '1'='1"],
    ["a path traversal string", "../../etc/passwd"],
    ["the word undefined", "undefined"],
    ["the word null", "null"],
    ["an encoded null byte", "%00"],
    ["a very long string", "a".repeat(5000)],
  ];

  it.each(badIds)("answers %s with 400 and touches nothing", async (_label, id) => {
    const alice = makeActor("Alice");
    seedReading(alice);
    const before = readingStore.snapshot();

    const res = await call(alice, id);

    // 400 means the id was refused before reaching the database; a 500 would
    // mean it got there unvalidated (Prisma raises P2023 for a bad @db.Uuid).
    expectBadRequest(res);
    expectNoInternals(res.body);
    expect(readingStore.snapshot()).toBe(before);
  });

  it("treats a well-formed but unknown id as 404", async () => {
    const alice = makeActor("Alice");
    expectNotFound(await call(alice, randomId()));
  });
});
