import { randomUUID } from "node:crypto";
import { vi, type Mock } from "vitest";

/**
 * In-memory stand-in for `prisma.reading`. Like the user fake, it reproduces
 * the Prisma/PostgreSQL behaviour that decides whether handlers are safe, so
 * that a handler which gets it wrong fails here instead of in production:
 *
 *  - `@@unique([userId, date, slot])` and `@id` violations throw P2002 with
 *    the same `meta.target` Prisma reports.
 *  - Missing records on update/delete throw P2025.
 *  - A malformed UUID in `id` / `userId` throws P2023 (what Prisma does for
 *    `@db.Uuid` columns), so an unvalidated `:id` becomes a visible 500.
 *  - A foreign key to a missing user throws P2003; an Int outside int32
 *    throws P2020; unknown fields and bad enum values throw a validation error.
 *  - `date` is `@db.Date`: Prisma rejects date-only strings ("2025-03-01")
 *    and requires a full ISO-8601 DateTime, and the database keeps only the
 *    UTC calendar day of whatever instant it is given. A handler that builds
 *    its Date in local time therefore stores the wrong day whenever the
 *    server's timezone is ahead of UTC, exactly as in production.
 *  - `orderBy: { slot }` follows the enum's declaration order (SLOTS), as
 *    PostgreSQL does, not alphabetical order.
 *  - `select`, `omit` and `include: { user }` are honoured, so a handler that
 *    pulls in the owner row really does leak `passwordHash` in these tests.
 *
 * It is NOT transactional: `$transaction` simply runs its operations, with no
 * rollback. Each individual operation is atomic.
 *
 * Race conditions are made deterministic with three tools:
 *  - every operation yields to the event loop first, so concurrent requests
 *    interleave at operation boundaries;
 *  - `gateReads(n)` makes the first n read operations wait for each other,
 *    which forces the classic check-then-write interleaving;
 *  - `beforeNextWrite(fn)` runs `fn` right before the next write, to simulate
 *    another client changing the data between a handler's read and its write.
 */

export const SLOTS = [
  "MORNING",
  "AFTER_BREAKFAST",
  "AFTER_LUNCH",
  "AFTER_DINNER",
] as const;
export type Slot = (typeof SLOTS)[number];

export interface StoredReading {
  id: string;
  userId: string;
  /** `@db.Date`: always midnight UTC of the stored calendar day. */
  date: Date;
  slot: Slot;
  value: number;
  createdAt: Date;
  updatedAt: Date;
}

export type ReadingOp =
  | "findMany"
  | "findFirst"
  | "findFirstOrThrow"
  | "findUnique"
  | "findUniqueOrThrow"
  | "count"
  | "aggregate"
  | "create"
  | "update"
  | "updateMany"
  | "delete"
  | "deleteMany";

const READ_OPS: ReadonlySet<ReadingOp> = new Set([
  "aggregate",
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "count",
]);

export interface UserLookup {
  /** Returns the full user row (including passwordHash) or undefined. */
  findUser(id: string): Record<string, unknown> | undefined;
}

// ---------------------------------------------------------------------------
// Prisma error construction
// ---------------------------------------------------------------------------

type PrismaNamespace = {
  PrismaClientKnownRequestError: new (
    message: string,
    init: { code: string; clientVersion: string; meta?: unknown },
  ) => Error;
  PrismaClientValidationError: new (
    message: string,
    init: { clientVersion: string },
  ) => Error;
};

let prismaNamespace: PrismaNamespace | null | undefined;

async function loadPrismaNamespace(): Promise<PrismaNamespace | null> {
  if (prismaNamespace !== undefined) return prismaNamespace;
  try {
    // Use the real classes when the generated client exists, so `instanceof`
    // checks in production code behave exactly as they would against Prisma.
    const generated = (await import("../../src/generated/prisma/client.js")) as {
      Prisma?: PrismaNamespace;
    };
    prismaNamespace = generated.Prisma ?? null;
  } catch {
    prismaNamespace = null;
  }
  return prismaNamespace;
}

export async function makeKnownRequestError(
  code: string,
  message: string,
  meta?: Record<string, unknown>,
): Promise<Error> {
  const ns = await loadPrismaNamespace();
  if (ns) {
    return new ns.PrismaClientKnownRequestError(message, {
      code,
      clientVersion: "test",
      meta,
    });
  }
  return Object.assign(new Error(message), {
    name: "PrismaClientKnownRequestError",
    code,
    meta,
  });
}

async function makeValidationError(message: string): Promise<Error> {
  const ns = await loadPrismaNamespace();
  if (ns) return new ns.PrismaClientValidationError(message, { clientVersion: "test" });
  return Object.assign(new Error(message), { name: "PrismaClientValidationError" });
}

const uniqueError = (target: string[]) =>
  makeKnownRequestError(
    "P2002",
    `Unique constraint failed on the fields: (${target.map((t) => `\`${t}\``).join(",")})`,
    { modelName: "Reading", target },
  );

const notFoundError = (what: string) =>
  makeKnownRequestError(
    "P2025",
    `An operation failed because it depends on one or more records that were required but not found. ${what}`,
    { modelName: "Reading", cause: what },
  );

// ---------------------------------------------------------------------------
// Value handling
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// What Prisma accepts for DateTime when given a string.
const ISO_DATETIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const INT32_MAX = 2_147_483_647;
const INT32_MIN = -2_147_483_648;

async function checkUuid(field: string, value: unknown): Promise<void> {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw await makeKnownRequestError(
      "P2023",
      `Inconsistent column data: Error creating UUID, invalid character in \`${field}\``,
      { modelName: "Reading", column: field },
    );
  }
}

/** Reproduces how a `@db.Date` column stores the instant it is handed. */
async function toDbDate(input: unknown): Promise<Date> {
  let instant: Date;
  if (input instanceof Date) {
    instant = input;
  } else if (typeof input === "string") {
    if (!ISO_DATETIME.test(input)) {
      throw await makeValidationError(
        `Invalid value for argument \`date\`: premature end of input. Expected ISO-8601 DateTime, got "${input}".`,
      );
    }
    instant = new Date(input);
  } else {
    throw await makeValidationError("Invalid value for argument `date`: expected DateTime.");
  }
  if (Number.isNaN(instant.getTime())) {
    throw await makeValidationError("Invalid value for argument `date`: Invalid Date.");
  }
  return new Date(
    Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate()),
  );
}

async function checkSlot(value: unknown): Promise<Slot> {
  if (typeof value !== "string" || !(SLOTS as readonly string[]).includes(value)) {
    throw await makeValidationError(
      `Invalid value for argument \`slot\`. Expected ReadingSlot, got ${JSON.stringify(value)}.`,
    );
  }
  return value as Slot;
}

async function checkValue(value: unknown): Promise<number> {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw await makeValidationError("Invalid value for argument `value`: expected Int.");
  }
  if (value > INT32_MAX || value < INT32_MIN) {
    throw await makeKnownRequestError(
      "P2020",
      "Value out of range for the type. The column `value` is an integer (int4).",
      { modelName: "Reading" },
    );
  }
  return value;
}

/** Unwrap Prisma's `{ set: x }` update syntax. */
const unwrapSet = (v: unknown) =>
  v && typeof v === "object" && !(v instanceof Date) && "set" in v
    ? (v as { set: unknown }).set
    : v;

const sameDay = (a: Date, b: Date) => a.getTime() === b.getTime();
const cloneRow = (r: StoredReading): StoredReading => ({
  ...r,
  date: new Date(r.date),
  createdAt: new Date(r.createdAt),
  updatedAt: new Date(r.updatedAt),
});

// ---------------------------------------------------------------------------
// where / projection / ordering
// ---------------------------------------------------------------------------

type Where = Record<string, unknown>;
type Args = {
  where?: Where;
  data?: Record<string, unknown>;
  select?: Record<string, unknown>;
  omit?: Record<string, boolean>;
  include?: Record<string, unknown>;
  orderBy?: unknown;
  skip?: number;
  take?: number;
  // aggregate()
  _count?: true | Record<string, boolean>;
  _sum?: Record<string, boolean>;
  _avg?: Record<string, boolean>;
  _min?: Record<string, boolean>;
  _max?: Record<string, boolean>;
};

function notImplemented(what: string): never {
  throw new Error(`fake-readings: ${what} is not implemented in this fake`);
}

async function normalizeWhere(where: Where | undefined): Promise<Where> {
  if (!where) return {};
  const out: Where = {};
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    switch (key) {
      case "id":
      case "userId": {
        if (typeof cond === "object" && cond !== null) {
          const c = cond as Record<string, unknown>;
          for (const inner of ["equals", "not"]) if (c[inner] !== undefined) await checkUuid(key, c[inner]);
          if (Array.isArray(c.in)) for (const v of c.in) await checkUuid(key, v);
          out[key] = c;
        } else {
          await checkUuid(key, cond);
          out[key] = cond;
        }
        break;
      }
      case "slot":
        out[key] = cond;
        break;
      case "value":
        out[key] = cond;
        break;
      case "date": {
        if (cond && typeof cond === "object" && !(cond instanceof Date)) {
          const c = cond as Record<string, unknown>;
          const normalized: Record<string, unknown> = {};
          for (const op of ["equals", "gt", "gte", "lt", "lte", "not"]) {
            if (c[op] !== undefined) normalized[op] = await toDbDate(c[op]);
          }
          out[key] = normalized;
        } else {
          out[key] = { equals: await toDbDate(cond) };
        }
        break;
      }
      case "userId_date_slot": {
        const c = cond as { userId: unknown; date: unknown; slot: unknown };
        await checkUuid("userId", c.userId);
        out[key] = {
          userId: c.userId,
          date: await toDbDate(c.date),
          slot: await checkSlot(c.slot),
        };
        break;
      }
      case "AND": {
        const parts = Array.isArray(cond) ? cond : [cond];
        out[key] = await Promise.all(parts.map((p) => normalizeWhere(p as Where)));
        break;
      }
      default:
        notImplemented(`where.${key}`);
    }
  }
  return out;
}

function compare(a: number | string, cond: Record<string, unknown>): boolean {
  const cmp = (v: unknown) => (v instanceof Date ? v.getTime() : (v as number | string));
  if (cond.equals !== undefined && a !== cmp(cond.equals)) return false;
  if (cond.not !== undefined && a === cmp(cond.not)) return false;
  if (cond.gt !== undefined && !(a > cmp(cond.gt))) return false;
  if (cond.gte !== undefined && !(a >= cmp(cond.gte))) return false;
  if (cond.lt !== undefined && !(a < cmp(cond.lt))) return false;
  if (cond.lte !== undefined && !(a <= cmp(cond.lte))) return false;
  if (Array.isArray(cond.in) && !cond.in.includes(a)) return false;
  return true;
}

function matches(row: StoredReading, where: Where): boolean {
  for (const [key, cond] of Object.entries(where)) {
    switch (key) {
      case "id":
      case "userId":
      case "slot":
      case "value": {
        const actual = row[key as "id" | "userId" | "slot" | "value"];
        if (cond && typeof cond === "object") {
          if (!compare(actual, cond as Record<string, unknown>)) return false;
        } else if (actual !== cond) return false;
        break;
      }
      case "date": {
        const asTimes = Object.fromEntries(
          Object.entries(cond as Record<string, Date>).map(([k, v]) => [k, v.getTime()]),
        );
        if (!compare(row.date.getTime(), asTimes)) return false;
        break;
      }
      case "userId_date_slot": {
        const c = cond as { userId: string; date: Date; slot: Slot };
        if (row.userId !== c.userId || !sameDay(row.date, c.date) || row.slot !== c.slot) return false;
        break;
      }
      case "AND":
        if (!(cond as Where[]).every((w) => matches(row, w))) return false;
        break;
    }
  }
  return true;
}

function requireUniqueWhere(where: Where | undefined, op: string): Where {
  const keys = Object.keys(where ?? {}).filter((k) => (where as Where)[k] !== undefined);
  if (!keys.includes("id") && !keys.includes("userId_date_slot")) {
    throw Object.assign(
      new Error(`fake-readings: ${op} requires a unique \`where\` (id or userId_date_slot)`),
      { name: "PrismaClientValidationError" },
    );
  }
  return where as Where;
}

function sortRows(rows: StoredReading[], orderBy: unknown): StoredReading[] {
  if (!orderBy) return rows;
  const clauses = (Array.isArray(orderBy) ? orderBy : [orderBy]) as Record<string, unknown>[];
  const keyed = clauses.flatMap((c) => Object.entries(c));
  return [...rows].sort((a, b) => {
    for (const [field, dirRaw] of keyed) {
      const dir = (typeof dirRaw === "object" && dirRaw !== null
        ? (dirRaw as { sort: string }).sort
        : dirRaw) === "desc" ? -1 : 1;
      const av = (a as unknown as Record<string, unknown>)[field];
      const bv = (b as unknown as Record<string, unknown>)[field];
      // PostgreSQL orders an enum by declaration order, not alphabetically.
      const key = (v: unknown): number | string =>
        field === "slot" ? SLOTS.indexOf(v as Slot) : v instanceof Date ? v.getTime() : (v as number | string);
      const an = key(av);
      const bn = key(bv);
      if (an < bn) return -1 * dir;
      if (an > bn) return 1 * dir;
    }
    return 0;
  });
}

function project(row: StoredReading, args: Args, users: UserLookup): Record<string, unknown> {
  const copy = cloneRow(row) as unknown as Record<string, unknown>;
  const withUser = (spec: unknown) => {
    const user = users.findUser(row.userId);
    if (!user) return null;
    if (spec && typeof spec === "object" && "select" in (spec as object)) {
      const sel = (spec as { select: Record<string, boolean> }).select;
      return Object.fromEntries(Object.entries(sel).filter(([, on]) => on).map(([k]) => [k, user[k]]));
    }
    return { ...user };
  };

  if (args.select) {
    return Object.fromEntries(
      Object.entries(args.select)
        .filter(([, on]) => on)
        .map(([key, spec]) => [key, key === "user" ? withUser(spec) : copy[key]]),
    );
  }
  if (args.omit) {
    for (const [key, on] of Object.entries(args.omit)) if (on) delete copy[key];
  }
  if (args.include?.user) copy.user = withUser(args.include.user);
  return copy;
}

// ---------------------------------------------------------------------------
// Store, faults, and the delegate
// ---------------------------------------------------------------------------

const ALLOWED_CREATE_KEYS = new Set([
  "id", "userId", "user", "date", "slot", "value", "createdAt", "updatedAt",
]);
const ALLOWED_UPDATE_KEYS = ALLOWED_CREATE_KEYS;

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export function createReadingDelegate(users: UserLookup) {
  const rows = new Map<string, StoredReading>();
  const failOnce = new Map<ReadingOp, Error>();
  const failing: { reads: Error | null; writes: Error | null } = { reads: null, writes: null };
  const beforeWrite: Array<() => void> = [];
  let gate: { size: number; waiting: Array<() => void>; timer: NodeJS.Timeout } | null = null;

  const releaseGate = () => {
    if (!gate) return;
    clearTimeout(gate.timer);
    const { waiting } = gate;
    gate = null;
    waiting.forEach((resume) => resume());
  };

  async function enter(op: ReadingOp): Promise<void> {
    const once = failOnce.get(op);
    if (once) {
      failOnce.delete(op);
      throw once;
    }
    const isRead = READ_OPS.has(op);
    if (isRead && failing.reads) throw failing.reads;
    if (!isRead && failing.writes) throw failing.writes;

    if (isRead && gate) {
      await new Promise<void>((resume) => {
        gate!.waiting.push(resume);
        if (gate!.waiting.length >= gate!.size) releaseGate();
      });
    }
    await tick();

    if (!isRead) beforeWrite.shift()?.();
  }

  function uniqueConflict(candidate: StoredReading, ignoreId?: string) {
    for (const existing of rows.values()) {
      if (existing.id === ignoreId) continue;
      if (existing.id === candidate.id) return ["id"];
      if (
        existing.userId === candidate.userId &&
        sameDay(existing.date, candidate.date) &&
        existing.slot === candidate.slot
      ) {
        return ["userId", "date", "slot"];
      }
    }
    return null;
  }

  async function applyData(
    target: StoredReading,
    data: Record<string, unknown>,
    allowed: Set<string>,
  ): Promise<StoredReading> {
    for (const key of Object.keys(data)) {
      if (!allowed.has(key)) {
        throw await makeValidationError(`Unknown argument \`${key}\` in data.`);
      }
    }
    const next = { ...target };
    if (data.id !== undefined) {
      await checkUuid("id", unwrapSet(data.id));
      next.id = unwrapSet(data.id) as string;
    }
    if (data.userId !== undefined) {
      await checkUuid("userId", unwrapSet(data.userId));
      next.userId = unwrapSet(data.userId) as string;
    }
    const connect = (data.user as { connect?: { id?: unknown } } | undefined)?.connect;
    if (connect) {
      await checkUuid("userId", connect.id);
      next.userId = connect.id as string;
    }
    if (data.date !== undefined) next.date = await toDbDate(unwrapSet(data.date));
    if (data.slot !== undefined) next.slot = await checkSlot(unwrapSet(data.slot));
    if (data.value !== undefined) next.value = await checkValue(unwrapSet(data.value));
    if (data.createdAt instanceof Date) next.createdAt = new Date(data.createdAt);
    if (next.userId !== target.userId) {
      if (!users.findUser(next.userId)) {
        throw await makeKnownRequestError(
          "P2003",
          "Foreign key constraint violated on the constraint: `Reading_userId_fkey`",
          { modelName: "Reading", field_name: "Reading_userId_fkey (index)" },
        );
      }
    }
    return next;
  }

  async function findMatching(args: Args): Promise<StoredReading[]> {
    const where = await normalizeWhere(args.where);
    return sortRows([...rows.values()].filter((r) => matches(r, where)), args.orderBy);
  }

  const impl = {
    findMany: async (args: Args = {}) => {
      await enter("findMany");
      let found = await findMatching(args);
      if (args.skip) found = found.slice(args.skip);
      if (args.take !== undefined) found = found.slice(0, args.take);
      return found.map((r) => project(r, args, users));
    },
    findFirst: async (args: Args = {}) => {
      await enter("findFirst");
      const [first] = await findMatching(args);
      return first ? project(first, args, users) : null;
    },
    findFirstOrThrow: async (args: Args = {}) => {
      await enter("findFirstOrThrow");
      const [first] = await findMatching(args);
      if (!first) throw await notFoundError("No Reading found");
      return project(first, args, users);
    },
    findUnique: async (args: Args) => {
      requireUniqueWhere(args.where, "findUnique");
      await enter("findUnique");
      const [first] = await findMatching(args);
      return first ? project(first, args, users) : null;
    },
    findUniqueOrThrow: async (args: Args) => {
      requireUniqueWhere(args.where, "findUniqueOrThrow");
      await enter("findUniqueOrThrow");
      const [first] = await findMatching(args);
      if (!first) throw await notFoundError("No Reading found");
      return project(first, args, users);
    },
    count: async (args: Args = {}) => {
      await enter("count");
      return (await findMatching(args)).length;
    },
    /**
     * Like Prisma's aggregate(): only the requested aggregates come back, and
     * over no rows sum/avg/min/max are null while the count is 0. Only the
     * numeric `value` column is supported (the only one the app aggregates).
     */
    aggregate: async (args: Args = {}) => {
      await enter("aggregate");
      const values = (await findMatching(args)).map((r) => r.value);
      const result: Record<string, unknown> = {};

      const numeric = (name: string, spec: Record<string, boolean> | undefined, reduce: (v: number[]) => number) => {
        if (!spec) return;
        const picked: Record<string, number | null> = {};
        for (const [field, on] of Object.entries(spec)) {
          if (!on) continue;
          if (field !== "value") notImplemented(`aggregate ${name}.${field}`);
          picked[field] = values.length ? reduce(values) : null;
        }
        result[name] = picked;
      };

      if (args._count === true) {
        result._count = values.length;
      } else if (args._count) {
        result._count = Object.fromEntries(
          Object.entries(args._count)
            .filter(([, on]) => on)
            .map(([field]) => [field, values.length]),
        );
      }
      numeric("_sum", args._sum, (v) => v.reduce((a, b) => a + b, 0));
      numeric("_avg", args._avg, (v) => v.reduce((a, b) => a + b, 0) / v.length);
      numeric("_min", args._min, (v) => Math.min(...v));
      numeric("_max", args._max, (v) => Math.max(...v));
      return result;
    },
    create: async (args: Args) => {
      await enter("create");
      const data = args.data ?? {};
      for (const key of Object.keys(data)) {
        if (!ALLOWED_CREATE_KEYS.has(key)) {
          throw await makeValidationError(`Unknown argument \`${key}\` in data.`);
        }
      }
      const ownerId = (data.userId ?? (data.user as { connect?: { id?: unknown } } | undefined)?.connect?.id) as unknown;
      for (const [field, present] of [
        ["userId", ownerId !== undefined],
        ["date", data.date !== undefined],
        ["slot", data.slot !== undefined],
        ["value", data.value !== undefined],
      ] as const) {
        if (!present) throw await makeValidationError(`Argument \`${field}\` is missing.`);
      }
      const now = new Date();
      const blank: StoredReading = {
        id: "", userId: "", date: now, slot: "MORNING", value: 0, createdAt: now, updatedAt: now,
      };
      const candidate = await applyData(
        { ...blank, id: randomUUID() },
        { ...data, userId: ownerId },
        ALLOWED_CREATE_KEYS,
      );
      const conflict = uniqueConflict(candidate);
      if (conflict) throw await uniqueError(conflict);
      rows.set(candidate.id, candidate);
      return project(candidate, args, users);
    },
    update: async (args: Args) => {
      const where = requireUniqueWhere(args.where, "update");
      await enter("update");
      const [target] = await findMatching({ where });
      if (!target) throw await notFoundError("Record to update not found.");
      const next = await applyData(target, args.data ?? {}, ALLOWED_UPDATE_KEYS);
      const conflict = uniqueConflict(next, target.id);
      if (conflict) throw await uniqueError(conflict);
      next.updatedAt = new Date();
      rows.delete(target.id);
      rows.set(next.id, next);
      return project(next, args, users);
    },
    updateMany: async (args: Args) => {
      await enter("updateMany");
      const targets = await findMatching(args);
      const staged: StoredReading[] = [];
      for (const target of targets) {
        const next = await applyData(target, args.data ?? {}, ALLOWED_UPDATE_KEYS);
        const conflict = uniqueConflict(next, target.id);
        if (conflict) throw await uniqueError(conflict);
        next.updatedAt = new Date();
        staged.push(next);
      }
      targets.forEach((t, i) => {
        rows.delete(t.id);
        rows.set(staged[i]!.id, staged[i]!);
      });
      return { count: targets.length };
    },
    delete: async (args: Args) => {
      const where = requireUniqueWhere(args.where, "delete");
      await enter("delete");
      const [target] = await findMatching({ where });
      if (!target) throw await notFoundError("Record to delete does not exist.");
      rows.delete(target.id);
      return project(target, args, users);
    },
    deleteMany: async (args: Args = {}) => {
      await enter("deleteMany");
      const targets = await findMatching(args);
      targets.forEach((t) => rows.delete(t.id));
      return { count: targets.length };
    },
  };
  // Unsupported methods fail loudly instead of returning `undefined`.
  const spied = Object.fromEntries(
    Object.entries(impl).map(([name, fn]) => [name, vi.fn(fn as (...a: never[]) => unknown)]),
  ) as Record<keyof typeof impl, Mock>;

  const delegate = new Proxy(spied, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && !(prop in target) && prop !== "then") {
        return () => notImplemented(`reading.${prop}`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const toRow = (input: {
    userId: string;
    date: string | Date;
    slot: Slot;
    value: number;
    id?: string;
  }): StoredReading => {
    const now = new Date();
    const day = typeof input.date === "string" ? new Date(`${input.date}T00:00:00.000Z`) : input.date;
    return {
      id: input.id ?? randomUUID(),
      userId: input.userId,
      date: new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate())),
      slot: input.slot,
      value: input.value,
      createdAt: now,
      updatedAt: now,
    };
  };

  const store = {
    clear: () => {
      rows.clear();
      failOnce.clear();
      failing.reads = null;
      failing.writes = null;
      beforeWrite.length = 0;
      releaseGate();
    },
    /** Arrange a reading directly (bypasses the API). Date is "YYYY-MM-DD". */
    insert(input: Parameters<typeof toRow>[0]): StoredReading {
      const row = toRow(input);
      rows.set(row.id, row);
      return cloneRow(row);
    },
    remove: (id: string) => rows.delete(id),
    all: (): StoredReading[] => [...rows.values()].map(cloneRow),
    byId: (id: string): StoredReading | undefined => {
      const row = rows.get(id);
      return row ? cloneRow(row) : undefined;
    },
    forUser: (userId: string) => [...rows.values()].filter((r) => r.userId === userId).map(cloneRow),
    /** Stable JSON picture of all rows, for "nothing changed" assertions. */
    snapshot: () =>
      JSON.stringify([...rows.values()].sort((a, b) => a.id.localeCompare(b.id))),
    /** The next call to `op` rejects with `error`. */
    failNext: (op: ReadingOp, error: Error) => void failOnce.set(op, error),
    /** Every read operation rejects (database unreachable). */
    failReads: (error: Error) => void (failing.reads = error),
    /** Every write operation rejects. */
    failWrites: (error: Error) => void (failing.writes = error),
    /** Run `fn` right before the next write operation (another client acts). */
    beforeNextWrite: (fn: () => void) => void beforeWrite.push(fn),
    /**
     * The first `size` read operations wait for each other before running,
     * forcing check-then-write handlers to interleave. Releases after
     * `timeoutMs` if fewer reads arrive (e.g. the handler does no pre-check).
     */
    gateReads: (size: number, timeoutMs = 250) => {
      releaseGate();
      gate = { size, waiting: [], timer: setTimeout(releaseGate, timeoutMs) };
    },
  };

  return { delegate, store };
}

export type ReadingStore = ReturnType<typeof createReadingDelegate>["store"];
