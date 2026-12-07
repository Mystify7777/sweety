import { describe, expect, it } from "vitest";

import {
  LIST_LIMITS,
  SLOTS,
  expectBadRequest,
  expectPublicReading,
  expectSuccess,
  makeActor,
  paginationFrom,
  readingsFrom,
  seedReading,
  type Actor,
} from "./support.js";

/**
 * GET /api/readings query: from, to (inclusive YYYY-MM-DD), slot, limit
 * (1..100, default 50), offset (0..100000, default 0). Newest date first; within
 * a day the later slot first (enum declaration order); `pagination.total` counts
 * every match, ignoring limit and offset. Unknown parameters are a 400.
 */

// Newest first, then the later slot of the day first, gives:
//   03-10 MORNING(107)  03-05 AFTER_LUNCH(106)
//   03-02 AFTER_DINNER(104) AFTER_BREAKFAST(105) MORNING(103)
//   03-01 AFTER_LUNCH(102) MORNING(101)
const arrange = () => {
  const alice = makeActor("Alice");
  const bob = makeActor("Bob");
  for (const [date, slot, value] of [
    ["2025-03-01", "MORNING", 101],
    ["2025-03-01", "AFTER_LUNCH", 102],
    ["2025-03-02", "MORNING", 103],
    ["2025-03-02", "AFTER_DINNER", 104],
    ["2025-03-02", "AFTER_BREAKFAST", 105],
    ["2025-03-05", "AFTER_LUNCH", 106],
    ["2025-03-10", "MORNING", 107],
  ] as const) {
    seedReading(alice, { date, slot, value });
  }
  // Another user's readings must never count towards, or appear in, any result.
  seedReading(bob, { date: "2025-03-02", slot: "MORNING", value: 999 });
  seedReading(bob, { date: "2025-03-04", slot: "AFTER_LUNCH", value: 998 });
  return alice;
};

const values = (body: unknown) => readingsFrom(body as { data?: unknown }).map((r) => r.value);

describe("GET /api/readings: ordering", () => {
  it("lists the newest date first, then the later slot of the day first", async () => {
    const alice = arrange();

    const res = await alice.api.list();

    expectSuccess(res);
    expect(values(res.body)).toEqual([107, 106, 104, 105, 103, 102, 101]);
    expect(paginationFrom(res.body)).toEqual({ total: 7, limit: 50, offset: 0 });
    readingsFrom(res.body).forEach(expectPublicReading);
  });

  it("returns the same order on every request", async () => {
    const alice = arrange();

    const first = values((await alice.api.list()).body);
    const second = values((await alice.api.list()).body);

    expect(second).toEqual(first);
  });

  it("is not affected by the order readings were created in", async () => {
    const alice = makeActor("Alice");
    for (const [date, slot, value] of [
      ["2025-03-02", "MORNING", 103],
      ["2025-03-01", "AFTER_LUNCH", 102],
      ["2025-03-02", "AFTER_DINNER", 104],
      ["2025-03-01", "MORNING", 101],
    ] as const) {
      seedReading(alice, { date, slot, value });
    }

    expect(values((await alice.api.list()).body)).toEqual([104, 103, 102, 101]);
  });
});

describe("GET /api/readings: from and to", () => {
  it.each([
    ["from", { from: "2025-03-02" }, [107, 106, 104, 105, 103], 5],
    ["to", { to: "2025-03-02" }, [104, 105, 103, 102, 101], 5],
    ["from and to", { from: "2025-03-02", to: "2025-03-05" }, [106, 104, 105, 103], 4],
    ["a single day (from = to)", { from: "2025-03-02", to: "2025-03-02" }, [104, 105, 103], 3],
    ["a range with no readings", { from: "2025-03-06", to: "2025-03-09" }, [], 0],
    ["a range that ends before any reading", { to: "2025-02-28" }, [], 0],
    ["a from after every reading", { from: "2025-03-11" }, [], 0],
  ] as const)("filters by %s, inclusive of both ends", async (_label, query, expected, total) => {
    const alice = arrange();

    const res = await alice.api.list(query);

    expectSuccess(res);
    expect(values(res.body)).toEqual(expected);
    expect(paginationFrom(res.body).total).toBe(total);
  });

  it.each([
    ["from after to", { from: "2025-03-05", to: "2025-03-01" }],
    ["an impossible date", { from: "2025-02-30" }],
    ["a non-ISO date", { to: "03/02/2025" }],
    ["an unpadded date", { from: "2025-3-2" }],
    ["a timestamp", { from: "2025-03-02T00:00:00Z" }],
    ["an offset timestamp", { to: "2025-03-02T23:30:00-08:00" }],
    ["garbage", { from: "garbage", to: "also-garbage" }],
    ["an empty value", { from: "" }],
  ])("rejects %s with 400", async (_label, query) => {
    const alice = arrange();

    expectBadRequest(await alice.api.list(query));
  });
});

describe("GET /api/readings: slot", () => {
  it.each(SLOTS)("filters by %s", async (slot) => {
    const alice = arrange();

    const res = await alice.api.list({ slot });

    expectSuccess(res);
    const readings = readingsFrom(res.body);
    expect(readings.length).toBeGreaterThan(0);
    expect(readings.every((r) => r.slot === slot)).toBe(true);
    expect(paginationFrom(res.body).total).toBe(readings.length);
  });

  it("returns only the matching slot, newest first", async () => {
    const alice = arrange();

    const res = await alice.api.list({ slot: "MORNING" });

    expect(values(res.body)).toEqual([107, 103, 101]);
  });

  it("combines with a date range", async () => {
    const alice = arrange();

    const res = await alice.api.list({ slot: "MORNING", from: "2025-03-02", to: "2025-03-05" });

    expect(values(res.body)).toEqual([103]);
    expect(paginationFrom(res.body).total).toBe(1);
  });

  it.each([
    ["a made-up slot", "NOPE"],
    ["lowercase", "morning"],
    ["an empty value", ""],
  ])("rejects %s with 400", async (_label, slot) => {
    const alice = arrange();

    expectBadRequest(await alice.api.list({ slot }));
  });

  it("rejects the slot parameter repeated", async () => {
    const alice = arrange();

    expectBadRequest(await alice.api.raw().get("/api/readings?slot=MORNING&slot=AFTER_LUNCH"));
  });
});

describe("GET /api/readings: limit and offset", () => {
  it("pages through the whole list in order, with no gaps and no repeats", async () => {
    const alice = arrange();
    const seen: unknown[] = [];

    for (let offset = 0; offset < 8; offset += 2) {
      const res = await alice.api.list({ limit: 2, offset });
      expectSuccess(res);
      expect(paginationFrom(res.body)).toEqual({ total: 7, limit: 2, offset });
      seen.push(...values(res.body));
    }

    expect(seen).toEqual([107, 106, 104, 105, 103, 102, 101]);
  });

  it.each([
    [{ limit: 3 }, [107, 106, 104], { total: 7, limit: 3, offset: 0 }],
    [{ limit: 3, offset: 3 }, [105, 103, 102], { total: 7, limit: 3, offset: 3 }],
    [{ limit: 3, offset: 6 }, [101], { total: 7, limit: 3, offset: 6 }],
    [{ offset: 5 }, [102, 101], { total: 7, limit: 50, offset: 5 }],
    [{ limit: 1 }, [107], { total: 7, limit: 1, offset: 0 }],
    [{ offset: 7 }, [], { total: 7, limit: 50, offset: 7 }],
    [{ offset: 50, limit: 10 }, [], { total: 7, limit: 10, offset: 50 }],
  ] as const)("limit/offset %j", async (query, expected, pagination) => {
    const alice = arrange();

    const res = await alice.api.list(query);

    expectSuccess(res);
    expect(values(res.body)).toEqual(expected);
    expect(paginationFrom(res.body)).toEqual(pagination);
  });

  it("applies limit and offset after the filters, and total ignores them", async () => {
    const alice = arrange();

    const res = await alice.api.list({ slot: "MORNING", limit: 1, offset: 1 });

    expect(values(res.body)).toEqual([103]);
    expect(paginationFrom(res.body)).toEqual({ total: 3, limit: 1, offset: 1 });
  });

  it("defaults the limit to 50 and allows up to 100", async () => {
    const alice = makeActor("Alice");
    seedMany(alice, 56); // 14 days x 4 slots

    const byDefault = await alice.api.list();
    const maximum = await alice.api.list({ limit: LIST_LIMITS.max });

    expect(readingsFrom(byDefault.body)).toHaveLength(LIST_LIMITS.default);
    expect(paginationFrom(byDefault.body)).toEqual({ total: 56, limit: 50, offset: 0 });
    expect(readingsFrom(maximum.body)).toHaveLength(56);
    expect(paginationFrom(maximum.body).limit).toBe(100);
  });

  it("accepts the largest offset", async () => {
    const alice = arrange();

    const res = await alice.api.list({ offset: LIST_LIMITS.maxOffset });

    expectSuccess(res);
    expect(readingsFrom(res.body)).toEqual([]);
  });

  it.each([
    ["limit 0", { limit: 0 }],
    ["limit above the maximum", { limit: LIST_LIMITS.max + 1 }],
    ["a negative limit", { limit: -1 }],
    ["a fractional limit", { limit: "1.5" }],
    ["a non-numeric limit", { limit: "abc" }],
    ["an exponent limit", { limit: "1e2" }],
    ["an empty limit", { limit: "" }],
    ["a limit too large to represent", { limit: "99999999999999999999" }],
    ["a negative offset", { offset: -1 }],
    ["an offset above the maximum", { offset: LIST_LIMITS.maxOffset + 1 }],
    ["a non-numeric offset", { offset: "abc" }],
    ["a fractional offset", { offset: "0.5" }],
  ])("rejects %s with 400", async (_label, query) => {
    const alice = arrange();

    expectBadRequest(await alice.api.list(query));
  });
});

describe("GET /api/readings: unknown query parameters", () => {
  it.each([
    ["page=2"],
    ["sort=value"],
    ["userId[]=a&userId[]=b"],
    ["limit=5&page=abc"],
  ])("rejects %s with 400", async (query) => {
    const alice = arrange();

    expectBadRequest(await alice.api.raw().get(`/api/readings?${query}`));
  });
});

function seedMany(alice: Actor, count: number) {
  let made = 0;
  for (let day = 1; made < count; day++) {
    for (const slot of SLOTS) {
      if (made === count) break;
      seedReading(alice, { date: `2025-01-${String(day).padStart(2, "0")}`, slot, value: 100 + made });
      made++;
    }
  }
}
