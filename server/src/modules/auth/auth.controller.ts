import type { Request, RequestHandler, Response } from "express";
import type { ZodType } from "zod";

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
