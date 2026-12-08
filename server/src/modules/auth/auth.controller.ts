import type { Request, RequestHandler, Response } from "express";
import type { ZodType } from "zod";

import { purgeExpiredRevocations, revokeToken } from "../../lib/auth/revocation.js";
import {
  loginSchema,
  registerSchema,
  type LoginInput,
  type RegisterInput,
} from "./auth.schemas.js";
import { AuthError, loginUser, registerUser } from "./auth.service.js";

function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);

  if (!result.success) {
    throw new AuthError(
      400,
      result.error.issues[0]?.message ?? "Invalid request body.",
    );
  }

  return result.data;
}

// Known AuthErrors are answered here; anything else goes to the central error
// handler, which hides internal details behind a generic 500.
function handleError(error: unknown, res: Response, next: (e: unknown) => void) {
  if (error instanceof AuthError) {
    res.status(error.status).json({ success: false, message: error.message });
    return;
  }
  next(error);
}

export const register: RequestHandler = async (req: Request, res, next) => {
  try {
    const input: RegisterInput = parseBody(registerSchema, req.body);
    const { user, token } = await registerUser(input);

    res.status(201).json({
      success: true,
      message: "Registration successful.",
      data: { user, token },
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

export const login: RequestHandler = async (req: Request, res, next) => {
  try {
    const input: LoginInput = parseBody(loginSchema, req.body);
    const { user, token } = await loginUser(input);

    res.status(200).json({
      success: true,
      message: "Login successful.",
      data: { user, token },
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

/**
 * Revokes the token this request was authenticated with, and only that token:
 * the user's other sessions keep working. Which token to revoke comes from the
 * verified Authorization header (`req.auth`), never from the request body.
 * Logging out twice with the same token is refused with 401 the second time,
 * like any other use of a revoked token.
 */
export const logout: RequestHandler = async (req: Request, res, next) => {
  try {
    const auth = req.auth;

    if (!auth) {
      res.status(401).json({ success: false, message: "Authentication required." });
      return;
    }

    await revokeToken(auth.tokenId, auth.tokenExpiresAt);

    // Housekeeping only: it must not be able to fail a logout that has
    // already taken effect.
    await purgeExpiredRevocations().catch(() => undefined);

    res.set("Cache-Control", "no-store").status(200).json({
      success: true,
      message: "Logout successful.",
      data: null,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};
