import type { RequestHandler, Response } from "express";

import {
  InvalidAccessTokenError,
  verifyAccessToken,
} from "../lib/auth/token.js";

const BEARER_PATTERN = /^Bearer +([^\s]+)$/i;

function unauthorized(res: Response, message: string): void {
  res
    .status(401)
    .set("WWW-Authenticate", 'Bearer realm="sweety"')
    .json({ success: false, message });
}

/**
 * Authenticates the request from the `Authorization: Bearer <token>` header
 * only. On success, sets `req.auth.userId` from the verified `sub` claim.
 */
export const requireAuth: RequestHandler = (req, res, next) => {
  const header = req.headers.authorization;

  if (!header) {
    unauthorized(res, "Authentication required.");
    return;
  }

  const match = BEARER_PATTERN.exec(header);

  if (!match?.[1]) {
    unauthorized(res, "Invalid authorization header.");
    return;
  }

  try {
    const { userId } = verifyAccessToken(match[1]);
    req.auth = { userId };
    next();
  } catch (error) {
    if (error instanceof InvalidAccessTokenError) {
      unauthorized(res, "Invalid or expired access token.");
      return;
    }

    next(error);
  }
};
