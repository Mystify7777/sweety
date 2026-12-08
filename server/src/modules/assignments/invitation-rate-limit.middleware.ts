import type { Request, RequestHandler } from "express";

import { FixedWindowCounter } from "../../lib/rate-limit/fixed-window-counter.js";
import { rateLimitClientKey } from "../../lib/rate-limit/client-ip.js";

const HOUR = 60 * 60 * 1000;
const QUARTER_HOUR = 15 * 60 * 1000;
export const INVITATION_RATE_LIMITS = Object.freeze({
  creation: { limit: 5, windowMs: HOUR, key: "patient account" },
  redemption: { limit: 10, windowMs: QUARTER_HOUR, key: "source IP (/64 for IPv6)" },
  maxKeys: 10_000,
});
function limiter(
  counter: FixedWindowCounter,
  max: number,
  keyFor: (req: Request) => string | undefined,
  now: () => number,
): RequestHandler {
  return (req, res, next) => {
    const actorId = req.auth?.userId;
    if (!actorId) {
      res.status(401).json({ success: false, message: "Authentication required." });
      return;
    }
    const key = keyFor(req);
    if (!key) {
      res.status(400).json({ success: false, message: "A valid source IP is required." });
      return;
    }
    counter.hit(key);
    const state = counter.peek(key)!;
    if (state.count > max) {
      const retryAfter = Math.max(1, Math.ceil((state.resetAt - now()) / 1000));
      res.set("Retry-After", String(retryAfter)).status(429).json({
        success: false,
        message: "Too many invitation requests. Try again later.",
      });
      return;
    }
    next();
  };
}

export function createInvitationRateLimiters(options: { now?: () => number; maxKeys?: number } = {}) {
  const maxKeys = options.maxKeys ?? INVITATION_RATE_LIMITS.maxKeys;
  const now = options.now ?? (() => Date.now());
  const createCounter = new FixedWindowCounter({ windowMs: INVITATION_RATE_LIMITS.creation.windowMs, maxKeys, now });
  const redeemCounter = new FixedWindowCounter({ windowMs: INVITATION_RATE_LIMITS.redemption.windowMs, maxKeys, now });
  return {
    creation: limiter(createCounter, INVITATION_RATE_LIMITS.creation.limit, (req) => req.auth?.userId, now),
    redemption: limiter(
      redeemCounter,
      INVITATION_RATE_LIMITS.redemption.limit,
      (req) => rateLimitClientKey(req.ip ?? req.socket.remoteAddress),
      now,
    ),
    creationCounter: createCounter,
    redemptionCounter: redeemCounter,
  };
}

const invitationLimiters = createInvitationRateLimiters();
export const limitInvitationCreation = invitationLimiters.creation;
export const limitInvitationRedemption = invitationLimiters.redemption;
