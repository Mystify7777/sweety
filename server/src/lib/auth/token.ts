import jwt from "jsonwebtoken";
import { z } from "zod";

import { env } from "../../config/env.js";

const ACCESS_TOKEN_ALGORITHM = "HS256";
const ACCESS_TOKEN_EXPIRES_IN = "7d";

const userIdSchema = z.uuid();

/**
 * Thrown when an access token cannot be trusted. The message is intentionally
 * generic so that no verification details or secrets reach callers or clients.
 */
export class InvalidAccessTokenError extends Error {
  constructor() {
    super("Invalid or expired access token.");
    this.name = "InvalidAccessTokenError";
  }
}

/**
 * Signs a short-lived access token whose `sub` claim is the user's UUID.
 */
export function signAccessToken(userId: string): string {
  if (!userIdSchema.safeParse(userId).success) {
    throw new TypeError("signAccessToken requires a valid user UUID.");
  }

  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: ACCESS_TOKEN_ALGORITHM,
    subject: userId,
    expiresIn: ACCESS_TOKEN_EXPIRES_IN,
  });
}

/**
 * Verifies signature, algorithm, and expiration, then returns the user ID
 * from the `sub` claim. Throws InvalidAccessTokenError for any failure.
 */
export function verifyAccessToken(token: string): { userId: string } {
  let payload: string | jwt.JwtPayload;

  try {
    payload = jwt.verify(token, env.JWT_SECRET, {
      algorithms: [ACCESS_TOKEN_ALGORITHM],
    });
  } catch {
    throw new InvalidAccessTokenError();
  }

  if (typeof payload === "string") {
    throw new InvalidAccessTokenError();
  }

  const subject = userIdSchema.safeParse(payload.sub);

  if (!subject.success) {
    throw new InvalidAccessTokenError();
  }

  return { userId: subject.data };
}
