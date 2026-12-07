import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TIME_ZONE,
  addDays,
  expectBadRequest,
  expectSuccess,
  makeActor,
  readingStore,
  seedReading,
  stableDay,
  todayIn,
  validReading,
} from "./support.js";

/**
 * Future dates are rejected. "Today" is the calendar date in the IANA zone
 * named by the X-Timezone header, `Asia/Kolkata` when it is absent. The header
 * is only evaluated when a date is being written: on create, and on a PATCH
 * that changes `date`. Every check compares calendar days as strings, so the
 * server's own timezone must make no difference (see dates.test.ts).
 */

const { header, default: DEFAULT_ZONE, futureMessage, invalidMessagePart } = TIME_ZONE;

const expectFuture = (res: { status: number; body: unknown }) => {
  expectBadRequest(res);
  expect(res.body).toEqual({ success: false, message: futureMessage });
};

const expectInvalidZone = (res: { status: number; body: unknown }) => {
  expectBadRequest(res);
  expect(res.body).toMatchObject({ message: expect.stringContaining(invalidMessagePart) });
};

describe("dates in the future everywhere", () => {
  // Two days past the UTC date is still ahead in every zone (the widest
  // offsets are UTC-12 and UTC+14), so these hold whichever zone is used.
  const farFuture = () => [addDays(todayIn("UTC"), 2), addDays(todayIn("UTC"), 400), "9999-12-31"];

  it("create rejects them", async () => {
    const alice = makeActor("Alice");

    for (const date of farFuture()) expectFuture(await alice.api.create(validReading({ date })));

    expect(readingStore.all()).toHaveLength(0);
  });

  it("update cannot move a reading into the future", async () => {
    const alice = makeActor("Alice");
    const row = seedReading(alice, { date: "2025-03-01" });

    for (const date of farFuture()) expectFuture(await alice.api.update(row.id, { date }));

    expect(readingStore.byId(row.id)?.date.toISOString()).toBe("2025-03-01T00:00:00.000Z");
  });

  it("a date two days in the past is accepted", async () => {
    const alice = makeActor("Alice");

    expectSuccess(await alice.api.create(validReading({ date: addDays(todayIn("UTC"), -2) })), 201);
  });
});

describe(`default zone (${DEFAULT_ZONE})`, () => {
  it("accepts today and rejects tomorrow on create", async () => {
    const alice = makeActor("Alice");

    const { result } = await stableDay(DEFAULT_ZONE, async (today) => ({
      today: await alice.api.create(validReading({ date: today })),
      tomorrow: await alice.api.create(validReading({ date: addDays(today, 1), slot: "AFTER_LUNCH" })),
    }));

    expectSuccess(result.today, 201);
    expectFuture(result.tomorrow);
    expect(readingStore.forUser(alice.user.id).map((r) => r.slot)).toEqual(["MORNING"]);
  });

  it("accepts today and rejects tomorrow when a PATCH changes the date", async () => {
    const alice = makeActor("Alice");

    const { result } = await stableDay(DEFAULT_ZONE, async (today) => {
      // stableDay clears readings between attempts, so seed inside it.
      const row = seedReading(alice, { date: "2025-03-01" });
      return {
        tomorrow: await alice.api.update(row.id, { date: addDays(today, 1) }),
        today: await alice.api.update(row.id, { date: today }),
      };
    });

    expectFuture(result.tomorrow);
    expectSuccess(result.today);
  });
});

describe(`${header} header`, () => {
  it.each([
    "UTC",
    "Asia/Kolkata",
    "Asia/Kathmandu",
    "America/New_York",
    "Europe/London",
    "America/Argentina/Buenos_Aires",
    "Australia/Lord_Howe",
    "Etc/GMT+5",
    "Pacific/Kiritimati",
  ])("accepts the IANA zone %s", async (zone) => {
    const alice = makeActor("Alice");

    expectSuccess(await alice.api.create(validReading({ date: "2025-03-01" }), zone), 201);
  });

  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC", "America/Argentina/Buenos_Aires"])(
    "with %s, that zone's today is accepted and its tomorrow is rejected",
    async (zone) => {
      const alice = makeActor("Alice");

      const { result } = await stableDay(zone, async (today) => ({
        today: await alice.api.create(validReading({ date: today }), zone),
        tomorrow: await alice.api.create(validReading({ date: addDays(today, 1), slot: "AFTER_LUNCH" }), zone),
      }));

      expectSuccess(result.today, 201);
      expectFuture(result.tomorrow);
    },
  );

  it("decides the outcome, not the default: UTC+14's today is in the future for UTC-11", async () => {
    // Kiritimati (UTC+14) is 25 hours ahead of Pago Pago (UTC-11), so its
    // calendar date is always later than Pago Pago's.
    const alice = makeActor("Alice");

    const { result } = await stableDay("Pacific/Kiritimati", async (kiritimatiToday) => ({
      asKiritimati: await alice.api.create(validReading({ date: kiritimatiToday }), "Pacific/Kiritimati"),
      asPagoPago: await alice.api.create(
        validReading({ date: kiritimatiToday, slot: "AFTER_LUNCH" }),
        "Pacific/Pago_Pago",
      ),
    }));

    expectSuccess(result.asKiritimati, 201);
    expectFuture(result.asPagoPago);
  });

  it("applies to a PATCH that changes the date", async () => {
    const alice = makeActor("Alice");

    const { result } = await stableDay("Pacific/Pago_Pago", async (today) => {
      const row = seedReading(alice, { date: "2025-03-01" });
      return {
        tomorrow: await alice.api.update(row.id, { date: addDays(today, 1) }, "Pacific/Pago_Pago"),
        today: await alice.api.update(row.id, { date: today }, "Pacific/Pago_Pago"),
      };
    });

    expectFuture(result.tomorrow);
    expectSuccess(result.today);
  });

  describe("clock pinned (deterministic at any time of day)", () => {
    // Only Date is faked; timers and sockets stay real. Accounts and tokens are
    // created after the clock is set so the tokens are valid at that instant.
    const pinTo = (iso: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });
    afterEach(() => vi.useRealTimers());

    it("the default zone is Asia/Kolkata even while UTC is still on the previous day", async () => {
      pinTo("2026-12-05T20:00:00Z"); // UTC 12-05 20:00 | Kolkata 12-06 01:30
      const alice = makeActor("Alice");

      const kolkataToday = await alice.api.create(validReading({ date: "2026-12-06" }));
      const kolkataTomorrow = await alice.api.create(validReading({ date: "2026-12-07", slot: "AFTER_LUNCH" }));

      expectSuccess(kolkataToday, 201); // would be a 400 if the default were UTC
      expectFuture(kolkataTomorrow);
    });

    it("a zone ahead of Kolkata accepts a date the default rejects", async () => {
      pinTo("2026-12-06T10:00:00Z"); // Kolkata 12-06 15:30 | Kiritimati 12-07 00:00
      const alice = makeActor("Alice");

      const byDefault = await alice.api.create(validReading({ date: "2026-12-07" }));
      const asKiritimati = await alice.api.create(validReading({ date: "2026-12-07" }), "Pacific/Kiritimati");

      expectFuture(byDefault);
      expectSuccess(asKiritimati, 201);
    });

    it("a zone behind UTC rejects a date that UTC and the default accept", async () => {
      pinTo("2026-12-06T02:00:00Z"); // UTC 12-06 | Kolkata 12-06 07:30 | Pago Pago 12-05 15:00
      const alice = makeActor("Alice");

      const byDefault = await alice.api.create(validReading({ date: "2026-12-06" }));
      const asPagoPago = await alice.api.create(validReading({ date: "2026-12-06", slot: "AFTER_LUNCH" }), "Pacific/Pago_Pago");
      const pagoPagoToday = await alice.api.create(validReading({ date: "2026-12-05", slot: "AFTER_DINNER" }), "Pacific/Pago_Pago");

      expectSuccess(byDefault, 201);
      expectFuture(asPagoPago);
      expectSuccess(pagoPagoToday, 201);
    });

    it("a PATCH is judged by the pinned day in the chosen zone", async () => {
      pinTo("2026-12-06T10:00:00Z"); // Kolkata 12-06 | Kiritimati 12-07
      const alice = makeActor("Alice");
      const row = seedReading(alice, { date: "2025-03-01" });

      expectFuture(await alice.api.update(row.id, { date: "2026-12-07" }));
      expectSuccess(await alice.api.update(row.id, { date: "2026-12-07" }, "Pacific/Kiritimati"));
      expectSuccess(await alice.api.update(row.id, { date: "2026-12-06" }));
    });
  });

  describe("an invalid zone", () => {
    it.each([
      ["not an IANA name", "Not/AZone"],
      ["a numeric offset", "+05:30"],
      ["an offset with a prefix", "UTC+5"],
      ["a path-like value", "../../etc/passwd"],
      ["punctuation", "Asia/Kolkata;x"],
      ["a bare unknown word", "Nowhere"],
      ["too long", "A".repeat(65)],
      ["empty", ""],
    ])("create rejects %s with 400 and stores nothing", async (_label, zone) => {
      const alice = makeActor("Alice");

      const res = await alice.api.create(validReading(), zone);

      expectInvalidZone(res);
      expect(readingStore.all()).toHaveLength(0);
    });

    it("a PATCH that changes the date rejects it with 400 and changes nothing", async () => {
      const alice = makeActor("Alice");
      const row = seedReading(alice, { date: "2025-03-01" });

      const res = await alice.api.update(row.id, { date: "2025-03-02" }, "Not/AZone");

      expectInvalidZone(res);
      expect(readingStore.byId(row.id)?.date.toISOString()).toBe("2025-03-01T00:00:00.000Z");
    });

    it.each([
      ["value-only", { value: 150 }, { value: 150, slot: "MORNING" }],
      ["slot-only", { slot: "AFTER_LUNCH" }, { value: 120, slot: "AFTER_LUNCH" }],
      ["value and slot", { value: 160, slot: "AFTER_DINNER" }, { value: 160, slot: "AFTER_DINNER" }],
    ])("a %s PATCH ignores it", async (_label, body, expected) => {
      const alice = makeActor("Alice");
      const row = seedReading(alice, { date: "2025-03-01", slot: "MORNING", value: 120 });

      const res = await alice.api.update(row.id, body, "Not/AZone");

      expectSuccess(res);
      expect(readingStore.byId(row.id)).toMatchObject(expected);
      expect(readingStore.byId(row.id)?.date.toISOString()).toBe("2025-03-01T00:00:00.000Z");
    });

    it("is not evaluated by list, get or delete", async () => {
      const alice = makeActor("Alice");
      const row = seedReading(alice);
      const zone = (req: import("supertest").Test) => req.set(header, "Not/AZone");

      expectSuccess(await zone(alice.api.list()));
      expectSuccess(await zone(alice.api.get(row.id)));
      expectSuccess(await zone(alice.api.remove(row.id)));
    });

    it("a body error is reported before the zone is looked at", async () => {
      const alice = makeActor("Alice");

      const res = await alice.api.create(validReading({ value: 5 }), "Not/AZone");

      expectBadRequest(res);
      expect((res.body as { message: string }).message).not.toContain(invalidMessagePart);
    });
  });
});
