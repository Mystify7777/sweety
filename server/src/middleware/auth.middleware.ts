import type { RequestHandler, Response } from "express";

import { isTokenRevoked } from "../lib/auth/revocation.js";
import {
  InvalidAccessTokenError,
  inspectAccessToken,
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
 * only. On success, sets `req.auth` from the verified token: the user from its
 * `sub` claim, plus the token's own identity and expiry (used by logout).
 *
 * A token is refused (401, with the same message as any other invalid or
 * expired token, so a client cannot tell revoked from expired) if its
 * signature or lifetime is wrong, or if logout has revoked it. The signature
 * is checked first, so a request with a forged or malformed token never
 * reaches the database. If the revocation list cannot be read the request
 * fails with an error instead of being let through.
 */
export const requireAuth: RequestHandler = async (req, res, next) => {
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
    const { userId, tokenId, expiresAt } = inspectAccessToken(match[1]);

    if (await isTokenRevoked(tokenId)) {
      unauthorized(res, "Invalid or expired access token.");
      return;
    }

    req.auth = { userId, tokenId, tokenExpiresAt: expiresAt };
    next();
  } catch (error) {
    if (error instanceof InvalidAccessTokenError) {
      unauthorized(res, "Invalid or expired access token.");
      return;
    }

    next(error);
  }
};
