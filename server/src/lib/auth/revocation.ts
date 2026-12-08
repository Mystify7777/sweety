import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../prisma.js";

/**
 * Server-side revocation of individual access tokens.
 *
 * Logging out stores the token's identity (`tokenId`, see token.ts) together
 * with the moment the token would have expired anyway. Authentication then
 * refuses any token whose identity is listed. The list lives in the database,
 * so a revocation survives restarts and applies to every API instance.
 *
 * A row is only useful until its token expires on its own, because an
 * expired token is refused by signature verification before this list is
 * consulted. Rows are therefore deleted once their time has passed:
 *  - every logout removes the rows that have already expired, and
 *  - `startRevocationCleanup` does the same on a timer, so rows do not linger
 *    when nobody logs out for a while.
 */

export const REVOCATION_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** True when logout has revoked this token. */
export async function isTokenRevoked(tokenId: string): Promise<boolean> {
  const row = await prisma.revokedToken.findUnique({
    where: { tokenId },
    select: { tokenId: true },
  });

  return row !== null;
}

/**
 * Revokes a token until `expiresAt`. Revoking an already revoked token is not
 * an error, so two simultaneous logouts with the same token both succeed.
 */
export async function revokeToken(tokenId: string, expiresAt: Date): Promise<void> {
  try {
    await prisma.revokedToken.create({ data: { tokenId, expiresAt } });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return;
    }

    throw error;
  }
}

/** Deletes revocations whose tokens have expired. Returns how many. */
export async function purgeExpiredRevocations(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.revokedToken.deleteMany({
    where: { expiresAt: { lte: now } },
  });

  return count;
}

/**
 * Purges expired revocations now and then every `intervalMs`. Returns a
 * function that stops it. The timer does not keep the process alive, and a
 * failed purge is logged rather than thrown: it will be retried next time.
 */
export function startRevocationCleanup(
  intervalMs: number = REVOCATION_CLEANUP_INTERVAL_MS,
): () => void {
  const run = () => {
    purgeExpiredRevocations().catch((error: unknown) => {
      console.error(
        "Could not purge expired token revocations:",
        error instanceof Error ? error.message : error,
      );
    });
  };

  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
