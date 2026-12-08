import { createHash, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { z } from "zod";

import { env } from "../../config/env.js";

const ACCESS_TOKEN_ALGORITHM = "HS256";
const ACCESS_TOKEN_EXPIRES_IN = "7d";
const MAX_TOKEN_ID_LENGTH = 100;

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

/** What a verified access token says, and the identity it can be revoked by. */
export interface AccessTokenDetails {
  userId: string;
  /** Stable, unique identity of this one token (see `tokenIdOf`). */
  tokenId: string;
  /** When the token stops being valid on its own. */
  expiresAt: Date;
}

/**
 * Signs a short-lived access token whose `sub` claim is the user's UUID.
 *
 * Every token also gets a random `jti`, so each issuance is individually
 * identifiable and can be revoked on its own. Two logins in the same second
 * would otherwise produce byte-identical tokens.
 */
export function signAccessToken(userId: string): string {
  if (!userIdSchema.safeParse(userId).success) {
    throw new TypeError("signAccessToken requires a valid user UUID.");
  }

  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: ACCESS_TOKEN_ALGORITHM,
    subject: userId,
    expiresIn: ACCESS_TOKEN_EXPIRES_IN,
    jwtid: randomUUID(),
  });
}

/**
 * The identity a token is revoked by.
 *
 * Tokens issued by this version carry a random `jti`. Tokens issued before it
 * existed have none and stay valid until they expire, so they are identified
 * by a digest of their DECODED signature instead. The signature is covered by
 * signature verification, so it is unique to the token. Digesting the decoded
 * bytes rather than the token text makes the identity independent of how the
 * signature happens to be spelled in base64url (several spellings decode to
 * the same bytes). jsonwebtoken currently rejects such alternative spellings
 * anyway, so this is defence in depth, not a fix for a known bypass.
 */
function tokenIdOf(token: string, payload: jwt.JwtPayload): string {
  const jti = payload.jti;

  if (typeof jti === "string" && jti.length > 0 && jti.length <= MAX_TOKEN_ID_LENGTH) {
    return `jti:${jti}`;
  }

  const signature = Buffer.from(token.split(".")[2] ?? "", "base64url");

  return `sig:${createHash("sha256").update(signature).digest("hex")}`;
}

/**
 * Verifies signature, algorithm, and expiration, and returns what the token
 * says along with the identity it can be revoked by. Throws
 * InvalidAccessTokenError for any failure. Does not know about revocation:
 * that is a separate, database-backed check (see revocation.ts).
 */
export function inspectAccessToken(token: string): AccessTokenDetails {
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

  if (!subject.success || typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw new InvalidAccessTokenError();
  }

  return {
    userId: subject.data,
    tokenId: tokenIdOf(token, payload),
    expiresAt: new Date(payload.exp * 1000),
  };
}

/**
 * Verifies signature, algorithm, and expiration, then returns the user ID
 * from the `sub` claim. Throws InvalidAccessTokenError for any failure.
 */
export function verifyAccessToken(token: string): { userId: string } {
  return { userId: inspectAccessToken(token).userId };
}
