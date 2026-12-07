import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { seedUser } from "../helpers/auth.js";
import { fakePrisma, readingStore } from "../helpers/fake-prisma.js";

/**
 * The readings tests are only as trustworthy as the fake they run against.
 * These tests pin the database behaviour that the other tests depend on, so a
 * change to the fake that quietly weakens it fails here first.
 */

const db = fakePrisma.reading;
const create = (userId: string, over: Record<string, unknown> = {}) =>
  db.create({
    data: { userId, date: new Date("2025-03-01T00:00:00.000Z"), slot: "MORNING", value: 100, ...over },
  });

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string; name: string }).code ?? (error as Error).name;
  }
  return "no error";
};

describe("fake reading delegate: constraints", () => {
  it("enforces @@unique([userId, date, slot]) with Prisma's P2002 target", async () => {
    const user = seedUser();
    await create(user.id);

    const error = await create(user.id, { value: 200 }).catch((e: unknown) => e as { code: string; meta: { target: string[] } });

    expect(error).toMatchObject({ code: "P2002", meta: { target: ["userId", "date", "slot"] } });
    expect(readingStore.all()).toHaveLength(1);
  });

  it("scopes uniqueness to the user, and to the day and slot", async () => {
    const a = seedUser({ email: "a@example.com" });
    const b = seedUser({ email: "b@example.com" });
    await create(a.id);

    await expect(create(b.id)).resolves.toBeTruthy();
    await expect(create(a.id, { slot: "AFTER_LUNCH" })).resolves.toBeTruthy();
    await expect(create(a.id, { date: new Date("2025-03-02T00:00:00.000Z") })).resolves.toBeTruthy();
  });

  it("rejects a foreign key to a user that does not exist (P2003)", async () => {
    expect(await code(create(randomUUID()))).toBe("P2003");
  });

  it("rejects a value outside int32 (P2020) and a non-integer value", async () => {
    const user = seedUser();
    expect(await code(create(user.id, { value: 2_147_483_648 }))).toBe("P2020");
    expect(await code(create(user.id, { value: 1.5 }))).toBe("PrismaClientValidationError");
  });

  it("rejects unknown fields and invalid enum values", async () => {
    const user = seedUser();
    expect(await code(create(user.id, { notAColumn: 1 }))).toBe("PrismaClientValidationError");
    expect(await code(create(user.id, { slot: "morning" }))).toBe("PrismaClientValidationError");
  });

  it("raises P2023 for a malformed UUID in id or userId, as @db.Uuid does", async () => {
    expect(await code(db.findFirst({ where: { id: "not-a-uuid" } }))).toBe("P2023");
    expect(await code(db.findMany({ where: { userId: "123" } }))).toBe("P2023");
    expect(await code(db.delete({ where: { id: "' OR 1=1" } }))).toBe("P2023");
  });

  it("raises P2025 when update or delete finds no record", async () => {
    const missing = randomUUID();
    expect(await code(db.update({ where: { id: missing }, data: { value: 1 } }))).toBe("P2025");
    expect(await code(db.delete({ where: { id: missing } }))).toBe("P2025");
  });

  it("applies an update that would collide as P2002, leaving both rows intact", async () => {
    const user = seedUser();
    const first = await create(user.id);
    const second = (await create(user.id, { slot: "AFTER_LUNCH" })) as { id: string };
    const before = readingStore.snapshot();

    expect(await code(db.update({ where: { id: second.id }, data: { slot: "MORNING" } }))).toBe("P2002");
    expect(readingStore.snapshot()).toBe(before);
    expect(first).toBeTruthy();
  });

  it("lets a reading keep its own slot on update (no self-conflict)", async () => {
    const user = seedUser();
    const row = (await create(user.id)) as { id: string };

    await expect(
      db.update({ where: { id: row.id }, data: { slot: "MORNING", value: 150 } }),
    ).resolves.toMatchObject({ value: 150 });
  });
});

describe("fake reading delegate: @db.Date semantics", () => {
  it("refuses a date-only string, as Prisma requires a full ISO DateTime", async () => {
    const user = seedUser();
    expect(await code(create(user.id, { date: "2025-03-01" }))).toBe("PrismaClientValidationError");
    await expect(create(user.id, { date: "2025-03-01T00:00:00.000Z" })).resolves.toBeTruthy();
  });

  it("keeps only the UTC calendar day of the instant it is given", async () => {
    const user = seedUser();
    // 23:30 on 1 March in UTC-8 is already 2 March in UTC.
    const row = (await create(user.id, { date: new Date("2025-03-01T23:30:00-08:00") })) as { date: Date };
    expect(row.date.toISOString()).toBe("2025-03-02T00:00:00.000Z");
  });

  it("exposes a local-time construction bug when the server is ahead of UTC", async () => {
    const user = seedUser();
    const original = process.env.TZ;
    process.env.TZ = "Asia/Kolkata";
    try {
      const localMidnight = new Date("2025-03-01T00:00:00"); // parsed as local time
      const row = (await create(user.id, { date: localMidnight })) as { date: Date };
      expect(row.date.toISOString()).toBe("2025-02-28T00:00:00.000Z");
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});

describe("fake reading delegate: ordering", () => {
  it("orders the slot enum by declaration order, as PostgreSQL does, not alphabetically", async () => {
    const user = seedUser();
    for (const slot of ["AFTER_LUNCH", "MORNING", "AFTER_DINNER", "AFTER_BREAKFAST"]) {
      await create(user.id, { slot });
    }

    const ascending = (await db.findMany({ orderBy: { slot: "asc" } })) as { slot: string }[];
    const descending = (await db.findMany({ orderBy: { slot: "desc" } })) as { slot: string }[];

    // Alphabetical order would put AFTER_BREAKFAST first and MORNING last.
    expect(ascending.map((r) => r.slot)).toEqual(["MORNING", "AFTER_BREAKFAST", "AFTER_LUNCH", "AFTER_DINNER"]);
    expect(descending.map((r) => r.slot)).toEqual(["AFTER_DINNER", "AFTER_LUNCH", "AFTER_BREAKFAST", "MORNING"]);
  });

  it("sorts by several keys, with skip and take applied after ordering", async () => {
    const user = seedUser();
    for (const [date, slot] of [["2025-03-01", "MORNING"], ["2025-03-02", "MORNING"], ["2025-03-02", "AFTER_LUNCH"]] as const) {
      await create(user.id, { date: new Date(`${date}T00:00:00.000Z`), slot });
    }

    const page = (await db.findMany({
      orderBy: [{ date: "desc" }, { slot: "desc" }],
      skip: 1,
      take: 2,
    })) as { date: Date; slot: string }[];

    expect(page.map((r) => `${r.date.toISOString().slice(0, 10)} ${r.slot}`)).toEqual([
      "2025-03-02 MORNING",
      "2025-03-01 MORNING",
    ]);
  });
});

describe("fake reading delegate: aggregate", () => {
  const stats = { _count: { _all: true }, _sum: { value: true }, _min: { value: true }, _max: { value: true } } as const;

  it("returns null sum, min and max and a zero count over no rows, as PostgreSQL does", async () => {
    const user = seedUser();

    expect(await db.aggregate({ where: { userId: user.id }, ...stats })).toEqual({
      _count: { _all: 0 },
      _sum: { value: null },
      _min: { value: null },
      _max: { value: null },
    });
  });

  it("aggregates only the rows its where matches, inclusive at both date bounds", async () => {
    const a = seedUser({ email: "a@example.com" });
    const b = seedUser({ email: "b@example.com" });
    for (const [user, day, slot, value] of [
      [a, "2025-03-01", "MORNING", 100],
      [a, "2025-03-02", "MORNING", 140],
      [a, "2025-03-03", "MORNING", 90],
      [a, "2025-03-04", "MORNING", 500],
      [b, "2025-03-02", "MORNING", 999],
    ] as const) {
      await create(user.id, { date: new Date(`${day}T00:00:00.000Z`), slot, value });
    }

    const result = await db.aggregate({
      where: {
        userId: a.id,
        date: { gte: new Date("2025-03-02T00:00:00.000Z"), lte: new Date("2025-03-03T00:00:00.000Z") },
      },
      ...stats,
    });

    expect(result).toEqual({ _count: { _all: 2 }, _sum: { value: 230 }, _min: { value: 90 }, _max: { value: 140 } });
  });

  it("returns only the aggregates that were asked for", async () => {
    const user = seedUser();
    await create(user.id, { value: 100 });

    const result = await db.aggregate({ where: { userId: user.id }, _max: { value: true } });

    expect(result).toEqual({ _max: { value: 100 } });
  });

  it("raises P2023 for a malformed userId, like every other operation", async () => {
    expect(await code(db.aggregate({ where: { userId: "nope" }, _count: true }))).toBe("P2023");
  });

  it("is a read: failReads makes it fail", async () => {
    const user = seedUser();
    readingStore.failReads(new Error("db down"));
    await expect(db.aggregate({ where: { userId: user.id }, _count: true })).rejects.toThrow("db down");
  });
});

describe("fake reading delegate: projection", () => {
  it("honours select, so an over-broad query is not hidden", async () => {
    const user = seedUser();
    const row = (await create(user.id)) as { id: string };

    const picked = await db.findFirst({ where: { id: row.id }, select: { id: true, value: true } });

    expect(Object.keys(picked as object).sort()).toEqual(["id", "value"]);
  });

  it("returns the owner's password hash for include: { user: true }", async () => {
    const user = seedUser();
    const row = (await create(user.id)) as { id: string };

    const withOwner = (await db.findFirst({ where: { id: row.id }, include: { user: true } })) as {
      user: { passwordHash: string };
    };

    expect(withOwner.user.passwordHash).toBe(user.passwordHash);
  });

  it("fails loudly on an operation it does not implement", () => {
    expect(() => (db as unknown as { upsert: () => void }).upsert()).toThrow(/not implemented/);
  });
});

describe("fake reading delegate: concurrency tools", () => {
  it("gateReads holds reads until enough have arrived, then releases them together", async () => {
    const user = seedUser();
    const order: string[] = [];
    readingStore.gateReads(2);

    const first = db.count({ where: { userId: user.id } }).then(() => order.push("first"));
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual([]); // still waiting for a second reader

    const second = db.count({ where: { userId: user.id } }).then(() => order.push("second"));
    await Promise.all([first, second]);
    expect(order).toHaveLength(2);
  });

  it("gateReads gives up after its timeout instead of hanging", async () => {
    const user = seedUser();
    readingStore.gateReads(2, 30);
    await expect(db.count({ where: { userId: user.id } })).resolves.toBe(0);
  });

  it("beforeNextWrite runs once, right before the write", async () => {
    const user = seedUser();
    const row = (await create(user.id)) as { id: string };
    readingStore.beforeNextWrite(() => readingStore.remove(row.id));

    expect(await code(db.update({ where: { id: row.id }, data: { value: 1 } }))).toBe("P2025");
    await expect(create(user.id)).resolves.toBeTruthy(); // hook was consumed
  });

  it("failNext fails exactly one call", async () => {
    const user = seedUser();
    readingStore.failNext("create", new Error("boom"));
    await expect(create(user.id)).rejects.toThrow("boom");
    await expect(create(user.id)).resolves.toBeTruthy();
  });
});
