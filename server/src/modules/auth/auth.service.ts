import bcrypt from "bcryptjs";

import { Prisma } from "../../generated/prisma/client.js";
import { signAccessToken } from "../../lib/auth/token.js";
import { prisma } from "../../lib/prisma.js";
import type { LoginInput, RegisterInput } from "./auth.schemas.js";

const BCRYPT_ROUNDS = 12;

// Valid bcrypt hash (cost 12) of a throwaway string. It is compared against
// when the email is unknown so that response time does not reveal whether an
// account exists.
const DUMMY_PASSWORD_HASH =
  "$2b$12$xXVgSRwMyrpPD3tXhQpPeO./0VWFvEjmKhaxu4FEY4NC9Qpau3n7K";

const publicUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  createdAt: true,
} as const;

export type PublicUser = Prisma.UserGetPayload<{
  select: typeof publicUserSelect;
}>;

export interface AuthResult {
  user: PublicUser;
  token: string;
}

// Expected, client-safe failure. The controller maps it to an HTTP response.
export class AuthError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

export async function registerUser(input: RegisterInput): Promise<AuthResult> {
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);

  try {
    const user = await prisma.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash,
      },
      select: publicUserSelect,
    });

    return { user, token: signAccessToken(user.id) };
  } catch (error) {
    // Covers the race where two requests register the same email at once.
    if (isUniqueConstraintError(error)) {
      throw new AuthError(409, "An account with this email already exists.");
    }
    throw error;
  }
}

export async function loginUser(input: LoginInput): Promise<AuthResult> {
  const record = await prisma.user.findUnique({
    where: { email: input.email },
    select: { ...publicUserSelect, passwordHash: true },
  });

  const passwordMatches = await bcrypt.compare(
    input.password,
    record?.passwordHash ?? DUMMY_PASSWORD_HASH,
  );

  if (!record || !passwordMatches) {
    throw new AuthError(401, "Invalid email or password.");
  }

  const { passwordHash: _passwordHash, ...user } = record;

  return { user, token: signAccessToken(user.id) };
}
