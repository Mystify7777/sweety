import { randomUUID } from "node:crypto";
import { vi } from "vitest";

import { createReadingDelegate } from "./fake-readings.js";
import { createRevokedTokenFake } from "./fake-revoked-tokens.js";

/**
 * In-memory stand-in for the parts of PrismaClient the auth feature uses.
 * It mimics Prisma semantics that matter for security:
 *  - `email` is unique (violations throw a P2002 known-request error)
 *  - `select` / `omit` are honoured, so a handler that forgets to exclude
 *    `passwordHash` really does leak it in these tests.
 * No network or database access happens anywhere in the test suite.
 */

export interface StoredUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: "PATIENT" | "DOCTOR" | "ADMIN";
  gender: "FEMALE" | "MALE" | "SELF_DESCRIBE" | "PREFER_NOT_TO_SAY" | null;
  genderDescription: string | null;
  dateOfBirth: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

type Where = { id?: string; email?: string };
type Projection = {
  select?: Record<string, boolean>;
  omit?: Record<string, boolean>;
};

const users = new Map<string, StoredUser>();

// Injectable failures, reset by `userStore.clear()` before every test.
const faults: { read: Error | null; create: Error | null } = {
  read: null,
  create: null,
};

function project(user: StoredUser | undefined, args: Projection = {}) {
  if (!user) return null;
  const copy: Record<string, unknown> = { ...user };
  if (args.select) {
    return Object.fromEntries(
      Object.entries(args.select)
        .filter(([, on]) => on)
        .map(([key]) => [key, copy[key]]),
    );
  }
  if (args.omit) {
    for (const [key, on] of Object.entries(args.omit)) {
      if (on) delete copy[key];
    }
  }
  return copy;
}

function find(where: Where | undefined): StoredUser | undefined {
  if (!where) return undefined;
  for (const user of users.values()) {
    if (where.id !== undefined && user.id !== where.id) continue;
    if (where.email !== undefined && user.email !== where.email) continue;
    if (where.id === undefined && where.email === undefined) continue;
    return user;
  }
  return undefined;
}

/** Build the error Prisma throws for a unique-constraint violation. */
export async function makeUniqueConstraintError(): Promise<Error> {
  const meta = { modelName: "User", target: ["email"] };
  try {
    // Use the real class when the generated client exists (after
    // `prisma generate`), so `instanceof` checks in production code work.
    const generated = (await import(
      "../../src/generated/prisma/client.js"
    )) as {
      Prisma?: {
        PrismaClientKnownRequestError: new (
          message: string,
          init: { code: string; clientVersion: string; meta?: unknown },
        ) => Error;
      };
    };
    if (generated.Prisma?.PrismaClientKnownRequestError) {
      return new generated.Prisma.PrismaClientKnownRequestError(
        "Unique constraint failed on the fields: (`email`)",
        { code: "P2002", clientVersion: "test", meta },
      );
    }
  } catch {
    // Generated client not available: fall back to a look-alike below.
  }
  return Object.assign(
    new Error("Unique constraint failed on the fields: (`email`)"),
    { name: "PrismaClientKnownRequestError", code: "P2002", meta },
  );
}

// Readings live in their own fake (see fake-readings.ts). It looks users up
// here so foreign keys and `include: { user: true }` behave like the database.
const readingFake = createReadingDelegate({
  findUser: (id) => {
    const user = users.get(id);
    return user ? { ...user } : undefined;
  },
});
export const readingStore = readingFake.store;

const revokedTokenFake = createRevokedTokenFake();
export const revokedTokenStore = revokedTokenFake.store;

export const fakePrisma = {
  reading: readingFake.delegate,
  revokedToken: revokedTokenFake.delegate,
  user: {
    findUnique: vi.fn(async (args: { where: Where } & Projection) => {
      if (faults.read) throw faults.read;
      return project(find(args.where), args);
    }),
    findUniqueOrThrow: vi.fn(async (args: { where: Where } & Projection) => {
      if (faults.read) throw faults.read;
      const row = project(find(args.where), args);
      if (!row) throw Object.assign(new Error("No User found"), { code: "P2025" });
      return row;
    }),
    findFirst: vi.fn(async (args: { where: Where } & Projection) => {
      if (faults.read) throw faults.read;
      return project(find(args.where), args);
    }),
    create: vi.fn(
      async (args: { data: Partial<StoredUser> } & Projection) => {
        if (faults.create) throw faults.create;
        const email = args.data.email as string;
        for (const existing of users.values()) {
          if (existing.email === email) throw await makeUniqueConstraintError();
        }
        const now = new Date();
        const row: StoredUser = {
          // Like Prisma, honour an explicitly supplied id.
          id: (args.data.id as string | undefined) ?? randomUUID(),
          name: args.data.name as string,
          email,
          passwordHash: args.data.passwordHash as string,
          role: (args.data.role as StoredUser["role"] | undefined) ?? "PATIENT",
          gender: (args.data.gender as StoredUser["gender"] | undefined) ?? null,
          genderDescription: (args.data.genderDescription as string | null | undefined) ?? null,
          dateOfBirth: (args.data.dateOfBirth as Date | null | undefined) ?? null,
          createdAt: now,
          updatedAt: now,
        };
        users.set(row.id, row);
        return project(row, args);
      },
    ),
  },
  // Runs the operations without rollback; sufficient for handlers that only
  // need the API shape. Individual operations are still atomic.
  $transaction: vi.fn(async (arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg)
      : (arg as (tx: unknown) => Promise<unknown>)(fakePrisma),
  ),
  $queryRaw: vi.fn(async () => [{ "?column?": 1 }]),
  $disconnect: vi.fn(async () => undefined),
};

/** Test-side helpers for arranging and inspecting state. */
export const userStore = {
  clear: () => {
    users.clear();
    faults.read = null;
    faults.create = null;
  },
  /** Every lookup rejects with `error` (e.g. database unreachable). */
  failReads: (error: Error) => {
    faults.read = error;
  },
  /** `create` rejects with `error` even if the email is free (e.g. a race). */
  failCreate: (error: Error) => {
    faults.create = error;
  },
  all: () => [...users.values()],
  byEmail: (email: string) => [...users.values()].find((u) => u.email === email),
  insert(
    row: Omit<StoredUser, "id" | "createdAt" | "updatedAt" | "role" | "gender" | "genderDescription" | "dateOfBirth">
      & Partial<Pick<StoredUser, "role" | "gender" | "genderDescription" | "dateOfBirth">>
      & Partial<StoredUser>,
  ) {
    const now = new Date();
    const full: StoredUser = {
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      role: "PATIENT",
      gender: null,
      genderDescription: null,
      dateOfBirth: null,
      ...row,
    };
    users.set(full.id, full);
    return full;
  },
  remove: (id: string) => users.delete(id),
};
