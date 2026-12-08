import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import dotenv from "dotenv";

dotenv.config({ path: resolve(process.cwd(), "../.env") });
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL must be configured in the workspace .env file.");

const schema = `doctor_test_${randomUUID().replaceAll("-", "")}`;
const admin = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
let schemaCreated = false;
let exitCode = 1;

try {
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;
  const isolatedUrl = new URL(process.env.DATABASE_URL);
  isolatedUrl.searchParams.set("schema", schema);
  const isolatedEnv = { ...process.env, DATABASE_URL: isolatedUrl.toString() };
  const migrate = spawnSync(process.execPath, [
    resolve(process.cwd(), "../node_modules/prisma/build/index.js"),
    "migrate", "deploy", "--config", "../prisma.config.ts",
  ], { cwd: process.cwd(), env: isolatedEnv, stdio: "inherit" });
  if (migrate.status !== 0) throw new Error(`Prisma migrate deploy failed${migrate.error ? `: ${migrate.error.message}` : ` (exit ${migrate.status})`}.`);

  const test = spawnSync(process.execPath, [
    resolve(process.cwd(), "../node_modules/vitest/vitest.mjs"),
    "run", "--config", "vitest.postgres.config.ts",
  ], { cwd: process.cwd(), env: isolatedEnv, stdio: "inherit" });
  exitCode = test.status ?? 1;
  if (test.error) throw test.error;
} finally {
  if (schemaCreated) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.$disconnect();
}

process.exitCode = exitCode;
