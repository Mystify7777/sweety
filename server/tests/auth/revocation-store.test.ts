import { afterEach, describe, expect, it, vi } from "vitest";

import {
  REVOCATION_CLEANUP_INTERVAL_MS,
  isTokenRevoked,
  purgeExpiredRevocations,
  revokeToken,
  startRevocationCleanup,
} from "../../src/lib/auth/revocation.js";
import { fakePrisma, revokedTokenStore } from "../helpers/fake-prisma.js";
import { makeKnownRequestError } from "../helpers/fake-readings.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const NOW = new Date("2026-06-01T09:00:00.000Z");
const inMs = (ms: number) => new Date(NOW.getTime() + ms);
const HOUR = 60 * 60 * 1000;

// Only the interval timers and the clock are faked. The fake database yields
// through the real setImmediate, so after a tick one real macrotask lets the
// purge it started run to completion.
const FAKE = { toFake: ["setInterval", "clearInterval", "Date"] as Array<"setInterval" | "clearInterval" | "Date"> };
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("isTokenRevoked", () => {
  it("is false for a token that was never revoked", async () => {
    expect(await isTokenRevoked("jti:never-seen")).toBe(false);
  });

  it("is true for a revoked token, and only for that one", async () => {
    revokedTokenStore.insert("jti:revoked", inMs(HOUR));

    expect(await isTokenRevoked("jti:revoked")).toBe(true);
    expect(await isTokenRevoked("jti:other")).toBe(false);
    expect(await isTokenRevoked("sig:revoked")).toBe(false); // the two identity kinds never collide
  });

  it("looks the token up by its primary key and reads nothing else", async () => {
    revokedTokenStore.insert("jti:a", inMs(HOUR));

    await isTokenRevoked("jti:a");

    expect(fakePrisma.revokedToken.findUnique).toHaveBeenCalledTimes(1);
    expect(fakePrisma.revokedToken.findUnique).toHaveBeenCalledWith({
      where: { tokenId: "jti:a" },
      select: { tokenId: true },
    });
  });

  it("propagates a database failure instead of answering false", async () => {
    revokedTokenStore.failAll(new Error("connection lost"));

    await expect(isTokenRevoked("jti:a")).rejects.toThrow("connection lost");
  });
});

describe("revokeToken", () => {
  it("records the token with the moment it would have expired", async () => {
    await revokeToken("jti:a", inMs(2 * HOUR));

    expect(revokedTokenStore.all()).toEqual([
      { tokenId: "jti:a", expiresAt: inMs(2 * HOUR), createdAt: expect.any(Date) },
    ]);
  });

  it("is idempotent: revoking again is not an error, adds no row, and keeps the original expiry", async () => {
    await revokeToken("jti:a", inMs(2 * HOUR));

    await expect(revokeToken("jti:a", inMs(5 * HOUR))).resolves.toBeUndefined();

    expect(revokedTokenStore.size).toBe(1);
    expect(revokedTokenStore.all()[0]?.expiresAt).toEqual(inMs(2 * HOUR));
  });

  it("survives two simultaneous revocations of the same token", async () => {
    const results = await Promise.allSettled([revokeToken("jti:a", inMs(HOUR)), revokeToken("jti:a", inMs(HOUR))]);

    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(revokedTokenStore.size).toBe(1);
  });

  it("keeps different tokens apart", async () => {
    await revokeToken("jti:a", inMs(HOUR));
    await revokeToken("jti:b", inMs(HOUR));

    expect(revokedTokenStore.size).toBe(2);
  });

  it("does not swallow other database errors", async () => {
    revokedTokenStore.failNext("create", new Error("disk full"));
    await expect(revokeToken("jti:a", inMs(HOUR))).rejects.toThrow("disk full");

    revokedTokenStore.failNext("create", await makeKnownRequestError("P2024", "pool timeout"));
    await expect(revokeToken("jti:b", inMs(HOUR))).rejects.toMatchObject({ code: "P2024" });

    expect(revokedTokenStore.size).toBe(0);
  });
});

describe("purgeExpiredRevocations", () => {
  it("deletes revocations whose tokens have expired and keeps the rest", async () => {
    revokedTokenStore.insert("jti:long-gone", inMs(-48 * HOUR));
    revokedTokenStore.insert("jti:just-expired", inMs(-1));
    revokedTokenStore.insert("jti:live", inMs(HOUR));
    revokedTokenStore.insert("jti:later", inMs(7 * 24 * HOUR));

    const removed = await purgeExpiredRevocations(NOW);

    expect(removed).toBe(2);
    expect(revokedTokenStore.all().map((r) => r.tokenId).sort()).toEqual(["jti:later", "jti:live"]);
  });

  it("treats the exact moment of expiry as expired, and one millisecond before as live", async () => {
    revokedTokenStore.insert("jti:at-expiry", NOW);
    revokedTokenStore.insert("jti:a-moment-left", inMs(1));

    await purgeExpiredRevocations(NOW);

    expect(revokedTokenStore.all().map((r) => r.tokenId)).toEqual(["jti:a-moment-left"]);
  });

  it("never removes a revocation that is still needed", async () => {
    for (let i = 0; i < 25; i++) revokedTokenStore.insert(`jti:live-${i}`, inMs((i + 1) * 60_000));

    expect(await purgeExpiredRevocations(NOW)).toBe(0);
    expect(revokedTokenStore.size).toBe(25);
  });

  it("returns 0 and does nothing on an empty table", async () => {
    expect(await purgeExpiredRevocations(NOW)).toBe(0);
  });

  it("uses the current time when none is given", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    revokedTokenStore.insert("jti:old", inMs(-1000));
    revokedTokenStore.insert("jti:new", inMs(1000));

    expect(await purgeExpiredRevocations()).toBe(1);
    expect(revokedTokenStore.all().map((r) => r.tokenId)).toEqual(["jti:new"]);
  });

  it("asks the database for a single range delete, not a row-by-row sweep", async () => {
    for (let i = 0; i < 10; i++) revokedTokenStore.insert(`jti:old-${i}`, inMs(-HOUR));

    await purgeExpiredRevocations(NOW);

    expect(fakePrisma.revokedToken.deleteMany).toHaveBeenCalledTimes(1);
    expect(fakePrisma.revokedToken.deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lte: NOW } } });
  });
});

describe("startRevocationCleanup", () => {
  it("purges straight away and then once per interval", async () => {
    vi.useFakeTimers(FAKE);
    revokedTokenStore.insert("jti:expired", new Date(Date.now() - 1000));

    const stop = startRevocationCleanup(HOUR);
    await settle();
    expect(fakePrisma.revokedToken.deleteMany).toHaveBeenCalledTimes(1);
    expect(revokedTokenStore.size).toBe(0);

    await vi.advanceTimersByTimeAsync(HOUR);
    await vi.advanceTimersByTimeAsync(HOUR);
    await settle();
    expect(fakePrisma.revokedToken.deleteMany).toHaveBeenCalledTimes(3);

    stop();
  });

  it("removes a revocation once its token has expired, without any logout happening", async () => {
    vi.useFakeTimers(FAKE);
    revokedTokenStore.insert("jti:expires-in-90-minutes", new Date(Date.now() + 90 * 60 * 1000));

    const stop = startRevocationCleanup(HOUR);
    await vi.advanceTimersByTimeAsync(HOUR);
    await settle();
    expect(revokedTokenStore.size).toBe(1); // still needed after 1 hour

    await vi.advanceTimersByTimeAsync(HOUR);
    await settle();
    expect(revokedTokenStore.size).toBe(0); // gone after the second sweep

    stop();
  });

  it("stops when told to", async () => {
    vi.useFakeTimers(FAKE);
    const stop = startRevocationCleanup(HOUR);
    await settle();
    fakePrisma.revokedToken.deleteMany.mockClear();

    stop();
    await vi.advanceTimersByTimeAsync(10 * HOUR);

    expect(fakePrisma.revokedToken.deleteMany).not.toHaveBeenCalled();
  });

  it("does not keep the process alive", () => {
    const spy = vi.spyOn(globalThis, "setInterval");

    const stop = startRevocationCleanup(HOUR);
    const timer = spy.mock.results[0]?.value as NodeJS.Timeout;
    stop();

    expect(timer.hasRef()).toBe(false);
  });

  it("logs a failed purge and keeps running instead of throwing", async () => {
    vi.useFakeTimers(FAKE);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    revokedTokenStore.failNext("deleteMany", new Error("db unreachable"));

    const stop = startRevocationCleanup(HOUR);
    await settle();

    expect(log).toHaveBeenCalledWith(expect.stringContaining("purge"), "db unreachable");

    // The next sweep works.
    revokedTokenStore.insert("jti:expired", new Date(Date.now() - 1000));
    await vi.advanceTimersByTimeAsync(HOUR);
    await settle();
    expect(revokedTokenStore.size).toBe(0);
    stop();
  });

  it("sweeps hourly by default", () => {
    expect(REVOCATION_CLEANUP_INTERVAL_MS).toBe(HOUR);
  });
});
