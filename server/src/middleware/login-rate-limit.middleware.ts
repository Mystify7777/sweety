import { createHash } from "node:crypto";
import type { RequestHandler, Response } from "express";

import { rateLimitClientKey } from "../lib/rate-limit/client-ip.js";
import {
  FixedWindowCounter,
  type Reservation,
  type WindowState,
} from "../lib/rate-limit/fixed-window-counter.js";

/**
 * Brute-force protection for `POST /api/auth/login`.
 *
 * Two budgets of FAILED attempts are enforced per fixed window:
 *
 *  - per account:   one client address trying one email address
 *                   (default 5 failures per 15 minutes)
 *  - per address:   one client address trying any emails
 *                   (default 100 failures per 15 minutes), which stops one
 *                   source from guessing across many accounts
 *
 * Once either budget is spent, every login request from that source (even
 * one with the correct password) is answered `429` until the window ends.
 *
 * What counts as a failed attempt is a `401` from the login handler. The
 * handler answers an unknown email and a wrong password with the same `401`
 * (and does the same bcrypt work for both), so both are counted identically
 * and nothing here can reveal whether an account exists: the status, body,
 * headers and remaining-attempts figures are the same for an email that is
 * registered and one that is not. Emails are only ever used as a SHA-256
 * digest, never stored.
 *
 * Successful logins are unaffected: they reset the account's budget and do
 * not use any of the address budget. Requests that fail validation (`400`)
 * or hit a server error are not credential guesses and are not counted.
 *
 * A slot is RESERVED when a request enters and given back unless the request
 * ends in a `401`. Counting only after the response would let an attacker send
 * a large batch of guesses in parallel (each bcrypt check takes a while), all
 * passing the check before any failure is recorded. With a reservation, at
 * most the budget's worth of guesses can ever be in flight or spent. The
 * flip side is that attempts still in flight count against the budget, so more
 * than `maxFailuresPerAccount` simultaneous logins for one account from one
 * address (or more than `maxFailuresPerIp` from one address) are refused even
 * if they would all have succeeded.
 *
 * Responses carry `RateLimit-Limit`, `RateLimit-Remaining` and
 * `RateLimit-Reset` (seconds) for whichever budget is tighter, and a `429`
 * adds `Retry-After`. Browsers only expose these headers to scripts if the
 * CORS configuration lists them in `Access-Control-Expose-Headers`.
 *
 * LIMITATIONS (by design: the counters live in memory)
 *  - State is per process. A restart clears every counter, and with several
 *    server instances each keeps its own, so the effective limit is multiplied
 *    by the instance count. Multi-instance deployments need a shared store
 *    (for example Redis) or a limit at the proxy/load balancer.
 *  - Memory is bounded (`maxKeys` per budget). Under a flood of distinct
 *    sources the entries closest to expiring are dropped first, which can
 *    release a throttled source early. The per-address budget keeps one
 *    source from creating many entries.
 *  - The client is identified by `req.ip`. Behind a reverse proxy Express must
 *    be told to trust it (`app.set("trust proxy", ...)`), otherwise every user
 *    appears to come from the proxy and shares one address budget. This module
 *    does not change that application setting.
 *  - Windows are fixed, not sliding: a source can use its full budget at the
 *    end of one window and again at the start of the next.
 *  - Many different source addresses attacking ONE account are not limited by
 *    the per-account budget (that is keyed per source). Only a shared store
 *    with a per-email budget could address that, at the cost of letting an
 *    attacker lock a user out.
 *  - IPv6 addresses are grouped by /64 and IPv4-mapped addresses are treated
 *    as IPv4.
 */

export interface LoginRateLimiterOptions {
  /** Length of each budget's window in milliseconds. */
  windowMs: number;
  /** Failed attempts allowed per source address and email. */
  maxFailuresPerAccount: number;
  /** Failed attempts allowed per source address, across all emails. */
  maxFailuresPerIp: number;
  /** Most distinct keys held per budget. */
  maxKeys: number;
  /** Clock in epoch milliseconds. Injectable for tests. */
  now?: () => number;
}

export const LOGIN_RATE_LIMIT_DEFAULTS: LoginRateLimiterOptions = {
  windowMs: 15 * 60 * 1000,
  maxFailuresPerAccount: 5,
  maxFailuresPerIp: 100,
  maxKeys: 10_000,
};

/** Identical for every cause, so the message reveals nothing about the account. */
export const LOGIN_RATE_LIMIT_MESSAGE = "Too many login attempts. Please try again later.";

export interface LoginRateLimiter {
  middleware: RequestHandler;
  /** Forgets every counter (used by tests). */
  reset(): void;
  /** How many keys each budget currently holds. */
  size(): { accounts: number; ips: number };
}

interface Budget {
  limit: number;
  state: WindowState | undefined;
}

const emailKey = (body: unknown): string | undefined => {
  const email = (body as { email?: unknown } | undefined)?.email;

  // Mirror the login schema's normalisation (trim + lowercase), so
  // "ALICE@x.com " and "alice@x.com" are one account, not two.
  if (typeof email !== "string") return undefined;

  const normalized = email.trim().toLowerCase();

  return normalized === ""
    ? undefined
    : createHash("sha256").update(normalized).digest("hex").slice(0, 32);
};

/**
 * Runs `listener` once, with the final status code, right before the response
 * head is written, whichever way the handler responds (json, send, end...).
 * Headers can still be set at that point.
 */
function onResponseHead(res: Response, listener: (statusCode: number) => void): void {
  const original = res.writeHead;
  let called = false;

  res.writeHead = function patched(this: Response, ...args: unknown[]) {
    if (!called) {
      called = true;
      const first = args[0];

      try {
        listener(typeof first === "number" ? first : this.statusCode);
      } catch {
        // Rate-limit bookkeeping must never be able to break a response.
      }
    }

    return (original as (...a: unknown[]) => Response).apply(this, args);
  } as Response["writeHead"];
}

export function createLoginRateLimiter(
  overrides: Partial<LoginRateLimiterOptions> = {},
): LoginRateLimiter {
  const options = { ...LOGIN_RATE_LIMIT_DEFAULTS, ...overrides };
  const now = options.now ?? (() => Date.now());
  const counterOptions = { windowMs: options.windowMs, maxKeys: options.maxKeys, now };
  const accounts = new FixedWindowCounter(counterOptions);
  const ips = new FixedWindowCounter(counterOptions);
  const windowSeconds = Math.ceil(options.windowMs / 1000);

  const secondsUntil = (resetAt: number) => Math.max(1, Math.ceil((resetAt - now()) / 1000));

  const setHeaders = (res: Response, budget: Budget) => {
    const used = budget.state?.count ?? 0;

    res.set({
      "RateLimit-Limit": String(budget.limit),
      "RateLimit-Remaining": String(Math.max(0, budget.limit - used)),
      "RateLimit-Reset": String(budget.state ? secondsUntil(budget.state.resetAt) : windowSeconds),
    });
  };

  // The budget closest to being spent; the account budget wins a tie, since
  // it is the one that applies to this particular login.
  const tightest = (account: Budget | undefined, ip: Budget): Budget => {
    if (!account) return ip;

    const remaining = (b: Budget) => b.limit - (b.state?.count ?? 0);

    return remaining(account) <= remaining(ip) ? account : ip;
  };

  const middleware: RequestHandler = (req, res, next) => {
    const ipKey = rateLimitClientKey(req.ip ?? req.socket.remoteAddress);
    const digest = emailKey(req.body);
    const accountKey = digest === undefined ? undefined : `${ipKey}|${digest}`;

    const ipBudget = (): Budget => ({ limit: options.maxFailuresPerIp, state: ips.peek(ipKey) });
    const accountBudget = (): Budget | undefined =>
      accountKey === undefined
        ? undefined
        : { limit: options.maxFailuresPerAccount, state: accounts.peek(accountKey) };

    const spent = (b: Budget | undefined) => b !== undefined && (b.state?.count ?? 0) >= b.limit;
    const before = { ip: ipBudget(), account: accountBudget() };

    if (spent(before.ip) || spent(before.account)) {
      // Wait for the later of the budgets that are spent.
      const blocking = [before.ip, before.account].filter(
        (b): b is Budget => spent(b) && b?.state !== undefined,
      );
      const governing = blocking.reduce((a, b) =>
        (b.state as WindowState).resetAt > (a.state as WindowState).resetAt ? b : a,
      );

      setHeaders(res, governing);
      res.set("Retry-After", String(secondsUntil((governing.state as WindowState).resetAt)));
      res.status(429).json({ success: false, message: LOGIN_RATE_LIMIT_MESSAGE });
      return;
    }

    // Reserve this attempt's slot in both budgets before any work is done.
    const reserved: { ip: Reservation; account?: Reservation } = { ip: ips.hit(ipKey) };
    if (accountKey !== undefined) reserved.account = accounts.hit(accountKey);

    onResponseHead(res, (status) => {
      if (status === 200) {
        // A successful login clears the account's failures but must not
        // refund the address budget's failures, or an attacker with one valid
        // account could reset it between guesses. Only this attempt's own
        // slot is given back.
        ips.release(reserved.ip);
        if (accountKey !== undefined) accounts.reset(accountKey);
      } else if (status !== 401) {
        // Not a credential guess (validation error, server error...).
        ips.release(reserved.ip);
        if (reserved.account) accounts.release(reserved.account);
      }
      // A 401 keeps its reservation: it is now a recorded failure.

      setHeaders(res, tightest(accountBudget(), ipBudget()));
    });

    next();
  };

  return {
    middleware,
    reset() {
      accounts.clear();
      ips.clear();
    },
    size: () => ({ accounts: accounts.size, ips: ips.size }),
  };
}

/** The limiter used by the application. */
export const loginRateLimiter = createLoginRateLimiter();
