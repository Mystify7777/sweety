declare global {
  namespace Express {
    interface Request {
      /**
       * Set by `requireAuth` from the verified JWT `sub` claim.
       * Undefined on routes that do not run `requireAuth`.
       */
      auth?: {
        userId: string;
      };
    }
  }
}

export {};
