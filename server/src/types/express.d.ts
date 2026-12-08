declare global {
  namespace Express {
    interface Request {
      /**
       * Set by `requireAuth` from the verified, non-revoked token.
       * Undefined on routes that do not run `requireAuth`.
       */
      auth?: {
        /** From the token's `sub` claim. */
        userId: string;
        /** Identity of this one token, for revoking it. */
        tokenId: string;
        /** When this token expires on its own. */
        tokenExpiresAt: Date;
      };
    }
  }
}

export {};
