/**
 * A bounded, in-memory counter with one fixed expiry window per key.
 *
 * Each key's window starts at its first hit and is never extended, so a
 * client cannot keep itself (or anyone else) locked out by hammering a key.
 *
 * Memory is bounded by `maxKeys`. Every entry shares the same window length,
 * so entries are created in expiry order and the Map's insertion order is
 * also expiry order: expired entries are always at the front. Making room is
 * therefore cheap (drop expired entries from the front, then, if the counter
 * is still full, the entry closest to expiring), with no full scans and no
 * background timers.
 *
 * State lives in this process only: it is lost on restart and is not shared
 * between instances (see login-rate-limit.middleware.ts for the consequences).
 */

export interface CounterOptions {
  /** Length of every key's window, in milliseconds. */
  windowMs: number;
  /** Most distinct keys held at once. */
  maxKeys: number;
  /** Clock in epoch milliseconds. Injectable for tests. */
  now?: () => number;
}

/** Identifies one window of one key, so a late release cannot touch a newer window. */
export interface Reservation {
  key: string;
  resetAt: number;
}

export interface WindowState {
  /** Hits in the current window. */
  count: number;
  /** When the window ends, in epoch milliseconds. */
  resetAt: number;
}

interface Entry extends WindowState {}

export class FixedWindowCounter {
  private readonly entries = new Map<string, Entry>();
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: CounterOptions) {
    if (!(options.windowMs > 0)) throw new RangeError("windowMs must be positive.");
    if (!(options.maxKeys >= 1)) throw new RangeError("maxKeys must be at least 1.");

    this.windowMs = options.windowMs;
    this.maxKeys = Math.floor(options.maxKeys);
    // Looked up on every call (not captured once), so a replaced clock is honoured.
    this.now = options.now ?? (() => Date.now());
  }

  /** Number of keys currently held (expired entries not yet dropped included). */
  get size(): number {
    return this.entries.size;
  }

  /** The key's live window, or undefined when it has none or it has expired. */
  peek(key: string): WindowState | undefined {
    const entry = this.entries.get(key);

    if (!entry) return undefined;

    if (entry.resetAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }

    return { count: entry.count, resetAt: entry.resetAt };
  }

  /** Counts one hit, opening a new window if the key has none. */
  hit(key: string): Reservation {
    const existing = this.peek(key);

    if (existing) {
      const entry = this.entries.get(key) as Entry;
      entry.count += 1;
      return { key, resetAt: entry.resetAt };
    }

    this.makeRoom();
    const resetAt = this.now() + this.windowMs;
    this.entries.set(key, { count: 1, resetAt });

    return { key, resetAt };
  }

  /**
   * Undoes one hit, but only if the window it was counted in is still the
   * live one. A hit counted in a window that has since expired is gone with
   * that window and must not reduce the count of the new one.
   */
  release(reservation: Reservation): void {
    const entry = this.entries.get(reservation.key);

    if (!entry || entry.resetAt !== reservation.resetAt) return;

    entry.count -= 1;
    if (entry.count <= 0) this.entries.delete(reservation.key);
  }

  /** Forgets a key entirely. */
  reset(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  // Drops expired entries from the front; if that is not enough, drops the
  // entry nearest to expiring (the oldest), which is the cheapest to lose.
  private makeRoom(): void {
    const now = this.now();

    for (const [key, entry] of this.entries) {
      if (entry.resetAt > now) break;
      this.entries.delete(key);
    }

    while (this.entries.size >= this.maxKeys) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }
}
