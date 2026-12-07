import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { formatCalendarDate } from "./readings.schemas.js";
import type {
  CreateReadingInput,
  ListReadingsQuery,
  UpdateReadingInput,
} from "./readings.schemas.js";

// `userId` is deliberately not selected: it is never part of the response.
const readingSelect = {
  id: true,
  date: true,
  slot: true,
  value: true,
  createdAt: true,
  updatedAt: true,
} as const;

type ReadingRow = Prisma.ReadingGetPayload<{ select: typeof readingSelect }>;

export interface PublicReading {
  id: string;
  date: string;
  slot: ReadingRow["slot"];
  value: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReadingList {
  readings: PublicReading[];
  pagination: { total: number; limit: number; offset: number };
}

// Expected, client-safe failure. The controller maps it to an HTTP response.
export class ReadingError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ReadingError";
  }
}

const NOT_FOUND = "Reading not found.";
const DUPLICATE = "A reading already exists for this date and slot.";

function toPublicReading(row: ReadingRow): PublicReading {
  return { ...row, date: formatCalendarDate(row.date) };
}

function prismaErrorCode(error: unknown): string | undefined {
  return error instanceof Prisma.PrismaClientKnownRequestError
    ? error.code
    : undefined;
}

// Translates the database errors this feature can expect into client-safe
// ones. Anything else is rethrown and becomes a generic 500.
function translateError(error: unknown): never {
  switch (prismaErrorCode(error)) {
    case "P2002": // (userId, date, slot) already taken, also from a race
      throw new ReadingError(409, DUPLICATE);
    case "P2025": // no row matched both id and owner
      throw new ReadingError(404, NOT_FOUND);
    case "P2003": // valid token, but the user row no longer exists
      throw new ReadingError(401, "Authentication required.");
    default:
      throw error;
  }
}

// Every query below filters on `userId` taken from the verified token, and
// every single-row operation puts it in the same `where` as the reading id.
// Ownership is therefore enforced atomically by the database: another user's
// reading is indistinguishable from one that does not exist (404), and there
// is no read-then-write window to race.

export async function createReading(
  userId: string,
  input: CreateReadingInput,
): Promise<PublicReading> {
  try {
    const row = await prisma.reading.create({
      data: { ...input, userId },
      select: readingSelect,
    });

    return toPublicReading(row);
  } catch (error) {
    return translateError(error);
  }
}

export async function listReadings(
  userId: string,
  query: ListReadingsQuery,
): Promise<ReadingList> {
  const where: Prisma.ReadingWhereInput = { userId };

  if (query.slot) where.slot = query.slot;
  if (query.from || query.to) {
    where.date = {
      ...(query.from && { gte: query.from }),
      ...(query.to && { lte: query.to }),
    };
  }

  const [rows, total] = await Promise.all([
    prisma.reading.findMany({
      where,
      select: readingSelect,
      // Newest first. Slots sort in declaration order, so descending puts the
      // latest slot of a day first. (userId, date, slot) is unique, so the
      // order is total and pagination is stable.
      orderBy: [{ date: "desc" }, { slot: "desc" }],
      take: query.limit,
      skip: query.offset,
    }),
    prisma.reading.count({ where }),
  ]);

  return {
    readings: rows.map(toPublicReading),
    pagination: { total, limit: query.limit, offset: query.offset },
  };
}

export async function getReading(
  userId: string,
  id: string,
): Promise<PublicReading> {
  const row = await prisma.reading.findFirst({
    where: { id, userId },
    select: readingSelect,
  });

  if (!row) throw new ReadingError(404, NOT_FOUND);

  return toPublicReading(row);
}

export async function updateReading(
  userId: string,
  id: string,
  input: UpdateReadingInput,
): Promise<PublicReading> {
  try {
    const row = await prisma.reading.update({
      where: { id, userId },
      data: input,
      select: readingSelect,
    });

    return toPublicReading(row);
  } catch (error) {
    return translateError(error);
  }
}

export async function deleteReading(
  userId: string,
  id: string,
): Promise<{ id: string }> {
  try {
    return await prisma.reading.delete({
      where: { id, userId },
      select: { id: true },
    });
  } catch (error) {
    return translateError(error);
  }
}
