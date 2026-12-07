import { afterEach, beforeEach, vi } from "vitest";

import { fakePrisma, readingStore, userStore } from "./helpers/fake-prisma.js";

// Replace the Prisma singleton for every test file. Nothing in the suite can
// reach a real database, whatever DATABASE_URL a developer has configured.
vi.mock("../src/lib/prisma.js", () => ({ prisma: fakePrisma }));

beforeEach(() => {
  userStore.clear();
  readingStore.clear();
  // The centralized error handler logs every error; keep test output readable.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});
