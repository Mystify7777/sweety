import { z } from "zod";

// bcrypt only uses the first 72 bytes of its input, so longer passwords are
// rejected at registration instead of being silently truncated.
const MAX_PASSWORD_BYTES = 72;

const emailSchema = z
  .string({ error: "Email is required." })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: "Enter a valid email address." }).max(254));

export const registerSchema = z.object({
  name: z
    .string({ error: "Name is required." })
    .trim()
    .min(1, "Name is required.")
    .max(100, "Name must be at most 100 characters."),

  email: emailSchema,

  // Passwords are intentionally not trimmed.
  password: z
    .string({ error: "Password is required." })
    .min(8, "Password must be at least 8 characters.")
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= MAX_PASSWORD_BYTES,
      `Password must be at most ${MAX_PASSWORD_BYTES} bytes.`,
    ),
});

export const loginSchema = z.object({
  email: emailSchema,

  // No minimum length here: login must not reveal password rules. The upper
  // bound matches registration so bcrypt never silently truncates the input.
  password: z
    .string({ error: "Password is required." })
    .min(1, "Password is required.")
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= MAX_PASSWORD_BYTES,
      "Password is too long.",
    ),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
