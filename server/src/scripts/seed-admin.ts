import bcrypt from "bcryptjs";
import { z } from "zod";

import "../config/env.js";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";

const BCRYPT_ROUNDS = 12;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

async function main(): Promise<void> {
  const name = requiredEnv("ADMIN_NAME");
  const email = requiredEnv("ADMIN_EMAIL").toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (name.length > 100) throw new Error("ADMIN_NAME must be at most 100 characters.");
  if (!z.email().max(254).safeParse(email).success) throw new Error("ADMIN_EMAIL must be a valid email address of at most 254 characters.");
  if (!password || password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
    throw new Error("ADMIN_PASSWORD is required and must be 8 to 72 UTF-8 bytes.");
  }

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } });
  if (existing) {
    if (existing.role === "ADMIN") {
      process.stdout.write("Configured administrator already exists; no changes made.\n");
      return;
    }
    throw new Error("Configured email belongs to a non-admin account; no changes made.");
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  try {
    await prisma.user.create({
      data: { name, email, passwordHash, role: "ADMIN" },
      select: { id: true },
    });
    process.stdout.write("Configured administrator created.\n");
  } catch (error) {
    // Another invocation may have inserted the email after our lookup.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await prisma.user.findUnique({ where: { email }, select: { role: true } });
      if (raced?.role === "ADMIN") {
        process.stdout.write("Configured administrator already exists; no changes made.\n");
        return;
      }
      throw new Error("Configured email was claimed by a non-admin account; no changes made.");
    }
    throw error;
  }
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Administrator seed failed."}\n`);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
