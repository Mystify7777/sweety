import type { RequestHandler } from "express";

import { FixedWindowCounter } from "../../lib/rate-limit/fixed-window-counter.js";

const HOUR = 60 * 60 * 1000;
const createLimit = Number(process.env.INVITATION_CREATE_LIMIT ?? 5);
const redeemLimit = Number(process.env.INVITATION_REDEEM_LIMIT ?? 10);
const createCounter = new FixedWindowCounter({ windowMs: HOUR, maxKeys: 10_000 });
const redeemCounter = new FixedWindowCounter({ windowMs: HOUR, maxKeys: 10_000 });

function limiter(counter: FixedWindowCounter, max: number, fallback: number): RequestHandler {
  return (req, res, next) => {
    const actorId = req.auth?.userId;
    if (!actorId) {
      res.status(401).json({ success: false, message: "Authentication required." });
      return;
    }
    counter.hit(actorId);
    const state = counter.peek(actorId)!;
    if (state.count > (Number.isInteger(max) && max > 0 ? max : fallback)) {
      const retryAfter = Math.max(1, Math.ceil((state.resetAt - Date.now()) / 1000));
      res.set("Retry-After", String(retryAfter)).status(429).json({
        success: false,
        message: "Too many invitation requests. Try again later.",
      });
      return;
    }
    next();
  };
}

export const limitInvitationCreation = limiter(createCounter, createLimit, 5);
export const limitInvitationRedemption = limiter(redeemCounter, redeemLimit, 10);
