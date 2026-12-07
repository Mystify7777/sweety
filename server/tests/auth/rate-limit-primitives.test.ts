import { afterEach, describe, expect, it, vi } from "vitest";

import { rateLimitClientKey } from "../../src/lib/rate-limit/client-ip.js";
import { FixedWindowCounter } from "../../src/lib/rate-limit/fixed-window-counter.js";

/** A counter whose clock the test controls. */
function counter(windowMs = 1000, maxKeys = 100) {
  const clock = { t: 1_000_000 };
  return { clock, counter: new FixedWindowCounter({ windowMs, maxKeys, now: () => clock.t }) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("FixedWindowCounter", () => {
  it("reads the current Date.now() on every call when no clock is given, so a replaced clock is honoured", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
    const c = new FixedWindowCounter({ windowMs: 60_000, maxKeys: 10 }); // built BEFORE the clock moves
    c.hit("a");

    vi.setSystemTime(new Date("2026-06-01T09:00:59Z"));
    expect(c.peek("a")?.count).toBe(1);

    vi.setSystemTime(new Date("2026-06-01T09:01:00Z"));
    expect(c.peek("a")).toBeUndefined();
  });

  describe("windows", () => {
    it("counts hits per key and opens the window at the first hit", () => {
      const { clock, counter: c } = counter(1000);

      c.hit("a");
      c.hit("a");
      c.hit("b");

      expect(c.peek("a")).toEqual({ count: 2, resetAt: clock.t + 1000 });
      expect(c.peek("b")).toEqual({ count: 1, resetAt: clock.t + 1000 });
      expect(c.peek("never")).toBeUndefined();
    });

    it("never extends a window, however many hits arrive", () => {
      const { clock, counter: c } = counter(1000);
      const opened = clock.t + 1000;

      c.hit("a");
      clock.t += 900;
      c.hit("a");
      c.hit("a");

      expect(c.peek("a")).toEqual({ count: 3, resetAt: opened });
    });

    it("expires exactly at resetAt: live one millisecond before, gone at it", () => {
      const { clock, counter: c } = counter(1000);
      c.hit("a");

      clock.t += 999;
      expect(c.peek("a")?.count).toBe(1);

      clock.t += 1;
      expect(c.peek("a")).toBeUndefined();
    });

    it("starts a fresh window after expiry", () => {
      const { clock, counter: c } = counter(1000);
      c.hit("a");
      c.hit("a");

      clock.t += 1000;
      c.hit("a");

      expect(c.peek("a")).toEqual({ count: 1, resetAt: clock.t + 1000 });
    });

    it("keeps keys independent", () => {
      const { counter: c } = counter();

      c.hit("a");
      c.hit("a");
      c.reset("a");

      expect(c.peek("a")).toBeUndefined();
      c.hit("b");
      expect(c.peek("b")?.count).toBe(1);
    });
  });

  describe("release", () => {
    it("undoes one hit", () => {
      const { counter: c } = counter();
      c.hit("a");
      const second = c.hit("a");

      c.release(second);

      expect(c.peek("a")?.count).toBe(1);
    });

    it("forgets the key when its last hit is undone", () => {
      const { counter: c } = counter();

      c.release(c.hit("a"));

      expect(c.peek("a")).toBeUndefined();
      expect(c.size).toBe(0);
    });

    it("cannot reduce the count of a newer window than the one the hit was counted in", () => {
      const { clock, counter: c } = counter(1000);
      const old = c.hit("a");

      clock.t += 1000; // that window is over
      c.hit("a");
      c.hit("a"); // new window: 2 hits
      c.release(old);

      expect(c.peek("a")?.count).toBe(2);
    });

    it("ignores a release for a key it no longer holds", () => {
      const { counter: c } = counter();
      const reservation = c.hit("a");
      c.reset("a");

      expect(() => c.release(reservation)).not.toThrow();
      expect(c.size).toBe(0);
    });
  });

  describe("bounded memory", () => {
    it("never holds more than maxKeys keys", () => {
      const { counter: c } = counter(1000, 50);

      for (let i = 0; i < 5000; i++) c.hit(`key-${i}`);

      expect(c.size).toBeLessThanOrEqual(50);
    });

    it("makes room by dropping the entry nearest to expiring first", () => {
      const { clock, counter: c } = counter(1000, 3);
      c.hit("first");
      clock.t += 10;
      c.hit("second");
      clock.t += 10;
      c.hit("third");
      clock.t += 10;

      c.hit("fourth");

      expect(c.size).toBe(3);
      expect(c.peek("first")).toBeUndefined();
      for (const key of ["second", "third", "fourth"]) expect(c.peek(key), key).toBeDefined();
    });

    it("drops expired entries before any live one", () => {
      const { clock, counter: c } = counter(1000, 2);
      c.hit("old");
      clock.t += 600;
      c.hit("live");
      clock.t += 400; // "old" has expired, "live" has 600 ms left

      c.hit("new");

      expect(c.peek("live")?.count).toBe(1);
      expect(c.peek("new")?.count).toBe(1);
      expect(c.size).toBe(2);
    });

    it("keeps a hot key's count while other keys are churned through", () => {
      const { counter: c } = counter(1000, 10);
      c.hit("hot");
      c.hit("hot");

      for (let i = 0; i < 8; i++) c.hit(`other-${i}`);

      expect(c.peek("hot")?.count).toBe(2);
    });

    it("clear() empties it", () => {
      const { counter: c } = counter();
      c.hit("a");
      c.hit("b");

      c.clear();

      expect(c.size).toBe(0);
    });
  });

  describe("robustness", () => {
    it("survives a clock that jumps backwards", () => {
      const { clock, counter: c } = counter(1000, 5);
      for (let i = 0; i < 5; i++) c.hit(`k${i}`);

      clock.t -= 60_000;

      expect(() => {
        for (let i = 0; i < 20; i++) c.hit(`more-${i}`);
      }).not.toThrow();
      expect(c.size).toBeLessThanOrEqual(5);
    });

    it.each([
      [{ windowMs: 0, maxKeys: 10 }],
      [{ windowMs: -5, maxKeys: 10 }],
      [{ windowMs: 1000, maxKeys: 0 }],
      [{ windowMs: Number.NaN, maxKeys: 10 }],
    ])("rejects invalid options %j", (options) => {
      expect(() => new FixedWindowCounter(options)).toThrow(RangeError);
    });
  });
});

describe("rateLimitClientKey", () => {
  it.each([
    ["an IPv4 address", "203.0.113.7", "203.0.113.7"],
    ["an IPv4-mapped IPv6 address", "::ffff:203.0.113.7", "203.0.113.7"],
    ["an IPv4-mapped address in capitals", "::FFFF:203.0.113.7", "203.0.113.7"],
    ["a full IPv6 address", "2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["a compressed IPv6 address", "2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["an IPv6 address with leading zeros", "2001:0db8:0001:0002::1", "2001:db8:1:2::/64"],
    ["an IPv6 address in capitals", "2001:DB8:1:2::1", "2001:db8:1:2::/64"],
    ["the last address of the /64", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"],
    ["IPv6 loopback", "::1", "0:0:0:0::/64"],
    ["the IPv6 unspecified address", "::", "0:0:0:0::/64"],
    ["an IPv6 address with a zone id", "fe80::1%eth0", "fe80:0:0:0::/64"],
    ["an IPv6 address with an embedded IPv4 tail", "64:ff9b::203.0.113.7", "64:ff9b:0:0::/64"],
  ])("%s", (_label, input, expected) => {
    expect(rateLimitClientKey(input)).toBe(expected);
  });

  it("gives addresses in the same /64 one key and different /64s different keys", () => {
    const key = rateLimitClientKey;

    expect(key("2001:db8:1:2::1")).toBe(key("2001:db8:1:2:aaaa:bbbb:cccc:dddd"));
    expect(key("2001:db8:1:2::1")).not.toBe(key("2001:db8:1:3::1"));
    expect(key("2001:db8:1:2::1")).not.toBe(key("2001:db9:1:2::1"));
  });

  it("treats an IPv4 address and its mapped form as one client", () => {
    expect(rateLimitClientKey("::ffff:198.51.100.9")).toBe(rateLimitClientKey("198.51.100.9"));
  });

  it("keeps different IPv4 addresses apart", () => {
    expect(rateLimitClientKey("198.51.100.9")).not.toBe(rateLimitClientKey("198.51.100.10"));
  });

  it.each([
    ["undefined", undefined],
    ["an empty string", ""],
    ["a word", "not-an-ip"],
    ["a short IPv4", "1.2.3"],
    ["a long IPv4", "1.2.3.4.5"],
    ["an out-of-range IPv4", "256.1.1.1"],
    ["a mapped out-of-range IPv4", "::ffff:999.1.1.1"],
    ["IPv6 with a bad digit", "2001:db8::g"],
    ["IPv6 with too many groups", "1:2:3:4:5:6:7:8:9"],
    ["IPv6 with two ::", "::1::2"],
    ["a script", "<script>"],
  ])("gives %s the shared 'unknown' key rather than a key of its own", (_label, input) => {
    expect(rateLimitClientKey(input)).toBe("unknown");
  });
});
