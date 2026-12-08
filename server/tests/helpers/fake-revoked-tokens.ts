import { vi } from "vitest";

import { makeKnownRequestError } from "./fake-readings.js";

/**
 * In-memory stand-in for `prisma.revokedToken`, behaving like the real table:
 *  - `tokenId` is the primary key: creating a second row with the same id
 *    throws P2002 (Prisma's unique-constraint error), atomically;
 *  - `deleteMany` supports the `expiresAt` range filters the app uses and
 *    returns `{ count }`;
 *  - unsupported operations and filters fail loudly instead of returning
 *    `undefined`;
 *  - every operation yields to the event loop first, so concurrent requests
 *    interleave the way they do against a real database.
 * Faults can be injected to test behaviour when the database is unavailable.
 */

export interface StoredRevokedToken {
  tokenId: string;
  expiresAt: Date;
  createdAt: Date;
}

type Op = "findUnique" | "create" | "deleteMany" | "count";

type Args = {
  where?: Record<string, unknown>;
  data?: Record<string, unknown>;
  select?: Record<string, boolean>;
};

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const notImplemented = (what: string): never => {
  throw new Error(`fake-revoked-tokens: ${what} is not implemented in this fake`);
};

export function createRevokedTokenFake() {
  const rows = new Map<string, StoredRevokedToken>();
  const failOnce = new Map<Op, Error>();
  let failEverything: Error | null = null;

  const enter = async (op: Op) => {
    const once = failOnce.get(op);
    if (once) {
      failOnce.delete(op);
      throw once;
    }
    if (failEverything) throw failEverything;
    await tick();
  };

  const asDate = (value: unknown, field: string): Date => {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
      throw Object.assign(new Error(`Invalid value for argument \`${field}\`: expected DateTime.`), {
        name: "PrismaClientValidationError",
      });
    }
    return value;
  };

  const matchesExpiry = (row: StoredRevokedToken, where: Record<string, unknown> | undefined) => {
    for (const [key, cond] of Object.entries(where ?? {})) {
      if (key !== "expiresAt") notImplemented(`where.${key}`);
      for (const [op, raw] of Object.entries(cond as Record<string, unknown>)) {
        const bound = asDate(raw, `expiresAt.${op}`).getTime();
        const at = row.expiresAt.getTime();
        const ok = op === "lte" ? at <= bound : op === "lt" ? at < bound : op === "gte" ? at >= bound : op === "gt" ? at > bound : notImplemented(`expiresAt.${op}`);
        if (!ok) return false;
      }
    }
    return true;
  };

  const impl = {
    findUnique: async (args: Args) => {
      await enter("findUnique");
      const id = args.where?.tokenId;
      if (typeof id !== "string") {
        throw Object.assign(new Error("Argument `where` needs a unique `tokenId`."), {
          name: "PrismaClientValidationError",
        });
      }
      const row = rows.get(id);
      if (!row) return null;
      if (args.select) {
        return Object.fromEntries(
          Object.entries(args.select).filter(([, on]) => on).map(([k]) => [k, (row as unknown as Record<string, unknown>)[k]]),
        );
      }
      return { ...row };
    },
    create: async (args: Args) => {
      await enter("create");
      const data = args.data ?? {};
      for (const key of Object.keys(data)) {
        if (!["tokenId", "expiresAt", "createdAt"].includes(key)) {
          throw Object.assign(new Error(`Unknown argument \`${key}\` in data.`), {
            name: "PrismaClientValidationError",
          });
        }
      }
      if (typeof data.tokenId !== "string" || data.tokenId === "") {
        throw Object.assign(new Error("Argument `tokenId` is missing."), { name: "PrismaClientValidationError" });
      }
      const expiresAt = asDate(data.expiresAt, "expiresAt");
      if (rows.has(data.tokenId)) {
        throw await makeKnownRequestError(
          "P2002",
          "Unique constraint failed on the fields: (`tokenId`)",
          { modelName: "RevokedToken", target: ["tokenId"] },
        );
      }
      const row = { tokenId: data.tokenId, expiresAt: new Date(expiresAt), createdAt: new Date() };
      rows.set(row.tokenId, row);
      return { ...row };
    },
    deleteMany: async (args: Args = {}) => {
      await enter("deleteMany");
      const doomed = [...rows.values()].filter((r) => matchesExpiry(r, args.where));
      doomed.forEach((r) => rows.delete(r.tokenId));
      return { count: doomed.length };
    },
    count: async (args: Args = {}) => {
      await enter("count");
      return [...rows.values()].filter((r) => matchesExpiry(r, args.where)).length;
    },
  };

  const spied = Object.fromEntries(
    Object.entries(impl).map(([name, fn]) => [name, vi.fn(fn as (...a: never[]) => unknown)]),
  ) as Record<keyof typeof impl, ReturnType<typeof vi.fn>>;

  const delegate = new Proxy(spied, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && !(prop in target) && prop !== "then") {
        return () => notImplemented(`revokedToken.${prop}`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const store = {
    clear: () => {
      rows.clear();
      failOnce.clear();
      failEverything = null;
    },
    /** Arrange a revocation directly, bypassing the API. */
    insert: (tokenId: string, expiresAt: Date) => {
      rows.set(tokenId, { tokenId, expiresAt, createdAt: new Date() });
    },
    all: (): StoredRevokedToken[] => [...rows.values()].map((r) => ({ ...r })),
    has: (tokenId: string) => rows.has(tokenId),
    get size() {
      return rows.size;
    },
    /** The next call to `op` rejects with `error`. */
    failNext: (op: Op, error: Error) => void failOnce.set(op, error),
    /** Every call rejects (database unreachable). */
    failAll: (error: Error) => void (failEverything = error),
  };

  return { delegate, store };
}
