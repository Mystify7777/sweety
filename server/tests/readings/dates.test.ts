import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TIME_ZONE,
  dateOf,
  expectBadRequest,
  expectSuccess,
  makeActor,
  readingFrom,
  readingStore,
  readingsFrom,
  seedReading,
  validReading,
} from "./support.js";

/**
 * `date` is a calendar day (@db.Date), not an instant. The classic bug is
 * building it in local time (`new Date("2025-03-01T00:00:00")`, `new Date(y,
 * m, d)`): on a server east of UTC that is the previous UTC day, which is the
 * day the database stores. These tests run the API under timezones on both
 * sides of UTC, with and without DST changes, and require the day the user
 * typed to be the day that is stored and returned. The timezone that decides
 * "is this date in the future" is a separate rule, covered in timezone.test.ts.
 */

const ZONES = [
  "UTC",
  "Asia/Kolkata", // +05:30, no DST: the maintainers' own zone
  "Pacific/Kiritimati", // +14:00, the furthest ahead
  "Pacific/Pago_Pago", // -11:00, the furthest behind
  "America/Los_Angeles", // -08:00/-07:00 with DST
  "Europe/London", // +00:00/+01:00 with DST
  "Pacific/Auckland", // +12:00/+13:00 with DST
  "Australia/Lord_Howe", // 30-minute DST shift
];

const DAYS = [
  "2025-01-01", // year start
  "2025-03-09", // US spring-forward
  "2025-03-30", // EU spring-forward
  "2025-10-26", // EU fall-back
  "2025-11-02", // US fall-back
  "2025-12-31", // year end
  "2024-02-29", // leap day
];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(ZONES)("calendar dates in server timezone %s", (zone) => {
  it("stores and returns exactly the day that was sent", async () => {
    vi.stubEnv("TZ", zone);
    const alice = makeActor("Alice");

    for (const day of DAYS) {
      const created = await alice.api.create(validReading({ date: day, slot: "MORNING" }));
      expectSuccess(created, 201);
      expect(dateOf(readingFrom(created.body)), `create response ${day}`).toBe(day);

      const id = readingFrom(created.body).id as string;
      expect(readingStore.byId(id)?.date.toISOString(), `stored ${day}`).toBe(`${day}T00:00:00.000Z`);

      const fetched = await alice.api.get(id);
      expect(dateOf(readingFrom(fetched.body)), `get ${day}`).toBe(day);
    }

    const listed = readingsFrom((await alice.api.list()).body).map(dateOf).sort();
    expect(listed).toEqual([...DAYS].sort());
  });

  it("moves a reading to exactly the day that was sent on update", async () => {
    vi.stubEnv("TZ", zone);
    const alice = makeActor("Alice");
    const row = seedReading(alice, { date: "2025-03-01" });

    for (const day of DAYS) {
      const res = await alice.api.update(row.id, { date: day });
      expectSuccess(res);
      expect(dateOf(readingFrom(res.body)), `update response ${day}`).toBe(day);
      expect(readingStore.byId(row.id)?.date.toISOString(), `stored ${day}`).toBe(`${day}T00:00:00.000Z`);
    }
  });

  it("filters a list by the same calendar days that were stored", async () => {
    vi.stubEnv("TZ", zone);
    const alice = makeActor("Alice");
    for (const day of DAYS) seedReading(alice, { date: day });

    for (const day of DAYS) {
      const res = await alice.api.list({ from: day, to: day });
      expect(readingsFrom(res.body).map(dateOf), `list ${day}`).toEqual([day]);
    }
  });
});

describe("one day is one day, whichever timezone the server is in", () => {
  it("treats the same date and slot as a duplicate across timezone changes", async () => {
    const alice = makeActor("Alice");

    vi.stubEnv("TZ", "UTC");
    expect((await alice.api.create(validReading({ date: "2025-03-01" }))).status).toBe(201);

    vi.stubEnv("TZ", "Asia/Kolkata");
    const again = await alice.api.create(validReading({ date: "2025-03-01" }));

    expect(again.status).toBe(409);
    expect(readingStore.all()).toHaveLength(1);
  });

  it("keeps neighbouring days distinct across timezone changes", async () => {
    const alice = makeActor("Alice");

    vi.stubEnv("TZ", "UTC");
    expect((await alice.api.create(validReading({ date: "2025-03-01" }))).status).toBe(201);

    vi.stubEnv("TZ", "Asia/Kolkata");
    expect((await alice.api.create(validReading({ date: "2025-03-02" }))).status).toBe(201);

    vi.stubEnv("TZ", "America/Los_Angeles");
    expect((await alice.api.create(validReading({ date: "2025-02-28" }))).status).toBe(201);

    const days = readingStore.all().map((r) => r.date.toISOString().slice(0, 10)).sort();
    expect(days).toEqual(["2025-02-28", "2025-03-01", "2025-03-02"]);
  });
});

describe("timestamps are never accepted where a calendar day is expected", () => {
  // Only `YYYY-MM-DD` is valid. Converting a timestamp to a day (to UTC or to
  // local time) can silently store a different day than the one written, so
  // every timestamp is refused, including midnight UTC and offset-free forms.
  const timestamps: Array<[string, string]> = [
    ["midnight UTC", "2025-03-01T00:00:00.000Z"],
    ["midnight UTC without milliseconds", "2025-03-01T00:00:00Z"],
    ["late evening UTC", "2025-03-01T23:59:59.999Z"],
    ["evening in UTC-8 (already tomorrow in UTC)", "2025-03-01T23:30:00-08:00"],
    ["just after midnight in UTC+5:30 (still yesterday in UTC)", "2025-03-01T00:30:00+05:30"],
    ["a local time with no offset", "2025-03-01T00:00:00"],
    ["hours and minutes only", "2025-03-01T00:00"],
    ["a space instead of the T", "2025-03-01 00:00:00"],
    ["epoch milliseconds as text", "1740787200000"],
  ];

  describe.each(["UTC", "Asia/Kolkata", "America/Los_Angeles"])("with the server in %s", (zone) => {
    it.each(timestamps)("create rejects %s", async (_label, sent) => {
      vi.stubEnv("TZ", zone);
      const alice = makeActor("Alice");

      const res = await alice.api.create(validReading({ date: sent }));

      expectBadRequest(res);
      expect(readingStore.all()).toHaveLength(0);
    });

    it.each(timestamps)("update rejects %s and keeps the stored day", async (_label, sent) => {
      vi.stubEnv("TZ", zone);
      const alice = makeActor("Alice");
      const row = seedReading(alice, { date: "2025-03-01" });

      const res = await alice.api.update(row.id, { date: sent });

      expectBadRequest(res);
      expect(readingStore.byId(row.id)?.date.toISOString()).toBe("2025-03-01T00:00:00.000Z");
    });
  });
});

describe("range limits of a calendar date", () => {
  it.each(["0001-01-01", "1899-12-31"])("%s is before the earliest accepted day and is rejected", async (day) => {
    const alice = makeActor("Alice");

    expectBadRequest(await alice.api.create(validReading({ date: day })));
    expect(readingStore.all()).toHaveLength(0);
  });

  it("accepts the earliest day, 1900-01-01, and returns it unchanged in any server timezone", async () => {
    for (const zone of ["UTC", "Asia/Kolkata", "America/Los_Angeles"]) {
      vi.stubEnv("TZ", zone);
      readingStore.clear();
      const alice = makeActor("Alice");

      const res = await alice.api.create(validReading({ date: "1900-01-01" }));

      expectSuccess(res, 201);
      expect(dateOf(readingFrom(res.body)), zone).toBe("1900-01-01");
    }
  });

  it("rejects the furthest possible date as being in the future", async () => {
    const alice = makeActor("Alice");

    const res = await alice.api.create(validReading({ date: "9999-12-31" }));

    expectBadRequest(res);
    expect(res.body).toMatchObject({ message: TIME_ZONE.futureMessage });
  });
});
