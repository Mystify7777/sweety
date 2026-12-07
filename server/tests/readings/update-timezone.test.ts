import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import app from "../../src/app.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import { bearer, seedUser, signToken } from "../helpers/auth.js";
import { fakePrisma } from "../helpers/fake-prisma.js";

// Minimal in-memory `reading.update`, enough for PATCH. It matches on id AND
// userId like the real query, and throws P2025 when nothing matches.
type Row = {
  id: string;
  userId: string;
  date: Date;
  slot: string;
  value: number;
  createdAt: Date;
  updatedAt: Date;
};

const rows = new Map<string, Row>();

(fakePrisma as unknown as { reading: unknown }).reading = {
  update: async ({
    where,
    data,
    select,
  }: {
    where: { id: string; userId: string };
    data: Partial<Row>;
    select: Record<string, boolean>;
  }) => {
    const row = rows.get(where.id);

    if (!row || row.userId !== where.userId) {
      throw new Prisma.PrismaClientKnownRequestError("No Reading found", {
        code: "P2025",
        clientVersion: "test",
      });
    }

    const next = { ...row, ...data, updatedAt: new Date() };
    rows.set(next.id, next);

    return Object.fromEntries(
      Object.entries(select)
        .filter(([, on]) => on)
        .map(([key]) => [key, next[key as keyof Row]]),
    );
  },
};

function seedReading(userId: string): Row {
  const now = new Date();
  const row: Row = {
    id: randomUUID(),
    userId,
    date: new Date("2026-03-01T00:00:00.000Z"),
    slot: "MORNING",
    value: 120,
    createdAt: now,
    updatedAt: now,
  };
  rows.set(row.id, row);
  return row;
}

const patch = (userId: string, readingId: string, body: object, timeZone?: string) => {
  const req = request(app)
    .patch(`/api/readings/${readingId}`)
    .set("Authorization", bearer(signToken({ sub: userId })));

  if (timeZone !== undefined) req.set("X-Timezone", timeZone);

  return req.send(body);
};

describe("PATCH /api/readings/:id and X-Timezone", () => {
  beforeEach(() => rows.clear());

  it("succeeds for a value-only update even when X-Timezone is invalid", async () => {
    const user = seedUser();
    const reading = seedReading(user.id);

    const res = await patch(user.id, reading.id, { value: 150 }, "Not/AZone");

    expect(res.status).toBe(200);
    expect(res.body.data.reading).toMatchObject({
      id: reading.id,
      value: 150,
      date: "2026-03-01",
    });
  });

  it("still rejects an invalid X-Timezone when the update includes a date", async () => {
    const user = seedUser();
    const reading = seedReading(user.id);

    const res = await patch(user.id, reading.id, { date: "2026-03-02" }, "Not/AZone");

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      message: expect.stringContaining("IANA"),
    });
    expect(rows.get(reading.id)?.date.toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });

  it("still rejects a future date in a valid X-Timezone", async () => {
    const user = seedUser();
    const reading = seedReading(user.id);

    const res = await patch(user.id, reading.id, { date: "9999-12-31" }, "Asia/Kolkata");

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Date must not be in the future.");
  });
});
