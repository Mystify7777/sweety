import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import app from "../../src/app.js";
import { errorHandler } from "../../src/middleware/error.middleware.js";
import { VALID_PASSWORD, bearer, seedUser, signToken, validRegistration } from "../helpers/auth.js";
import { readingStore, userStore } from "../helpers/fake-prisma.js";

const MALFORMED_MESSAGE = "Malformed JSON in request body.";

// A secret placed inside every malformed body. If it ever shows up in a
// response or a log line, the handler leaked what the client submitted.
const MARKER = "hunter2-LEAK-MARKER";

const malformedBodies: [string, string][] = [
  ["a truncated object", `{"email": "a@b.co", "password": "${MARKER}"`],
  ["an unquoted key", `{password: "${MARKER}"}`],
  ["a trailing comma", `{"password": "${MARKER}",}`],
  ["single quotes", `{'password': '${MARKER}'}`],
  ["an unterminated string", `{"password": "${MARKER}`],
  ["a top-level string (strict mode)", `"${MARKER}"`],
  ["plain text", `password=${MARKER}`],
];

// Anything that would reveal the parser, the position of the error, or a
// fragment of the body.
const PARSER_INTERNALS = [
  /position/i,
  /line \d/i,
  /column/i,
  /unexpected/i,
  /expected/i,
  /token/i,
  /in JSON/i,
  /not valid JSON/i,
  /SyntaxError/i,
  /body-parser/i,
  /node_modules/i,
  /\bat .*\(/, // stack frame
];

function expectGenericMalformedJsonResponse(res: { status: number; body: unknown; text: string }) {
  expect(res.status).toBe(400);
  // Exactly the stable envelope: no extra fields such as `type`, `body`, `stack`.
  expect(res.body).toEqual({ success: false, message: MALFORMED_MESSAGE });

  expect(res.text).not.toContain(MARKER);
  for (const pattern of PARSER_INTERNALS) expect(res.text).not.toMatch(pattern);
}

function spyOnAllConsoleOutput() {
  return (["error", "warn", "info", "log", "debug"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined),
  );
}

function loggedText(spies: ReturnType<typeof spyOnAllConsoleOutput>): string {
  return JSON.stringify(
    spies.flatMap((spy) => spy.mock.calls.map((call) => call.map((arg) => (arg instanceof Error ? { ...arg, message: arg.message, stack: arg.stack } : arg)))),
  );
}

afterEach(() => vi.restoreAllMocks());

describe("malformed JSON bodies", () => {
  describe.each(malformedBodies)("%s", (_label, raw) => {
    it.each([
      ["POST /api/auth/login", () => request(app).post("/api/auth/login")],
      ["POST /api/auth/register", () => request(app).post("/api/auth/register")],
      ["GET /api/health", () => request(app).get("/api/health")],
    ])("returns the generic 400 envelope for %s", async (_name, build) => {
      const res = await build().set("Content-Type", "application/json").send(raw);

      expectGenericMalformedJsonResponse(res);
    });

    it("returns the generic 400 envelope for authenticated readings routes", async () => {
      const user = seedUser();
      const auth = bearer(signToken({ sub: user.id }));
      const calls = [
        request(app).post("/api/readings"),
        request(app).patch("/api/readings/2c0f1a56-6f0e-4a77-9a7a-9b1a3d0d2f10"),
      ];

      for (const call of calls) {
        expectGenericMalformedJsonResponse(
          await call.set("Authorization", auth).set("Content-Type", "application/json").send(raw),
        );
      }
      expect(readingStore.all()).toHaveLength(0);
    });
  });

  it("is answered before authentication, so it reveals nothing about credentials either", async () => {
    const res = await request(app)
      .post("/api/readings")
      .set("Content-Type", "application/json")
      .send("{ nope");

    expectGenericMalformedJsonResponse(res);
  });

  it("does not create or change anything", async () => {
    const before = userStore.all().length;

    await request(app)
      .post("/api/auth/register")
      .set("Content-Type", "application/json")
      .send(`{"name": "Asha", "email": "asha@example.com", "password": "${MARKER}"`);

    expect(userStore.all()).toHaveLength(before);
  });

  it("never writes the submitted body to the logs", async () => {
    const spies = spyOnAllConsoleOutput();

    await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(`{"email": "a@b.co", "password": "${MARKER}"`);

    expect(loggedText(spies)).not.toContain(MARKER);
  });

  it("keeps working for the next request after a malformed one", async () => {
    await request(app).post("/api/auth/login").set("Content-Type", "application/json").send("{ nope");

    const res = await request(app).post("/api/auth/register").send(validRegistration);

    expect(res.status).toBe(201);
  });
});

describe("valid JSON is unaffected", () => {
  it("still reaches the route: register succeeds with 201", async () => {
    const res = await request(app).post("/api/auth/register").send(validRegistration);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
  });

  it("still reaches the route: wrong credentials give the route's own 401", async () => {
    const user = seedUser();

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: user.email, password: `${VALID_PASSWORD}-wrong` });

    expect(res.status).toBe(401);
    expect(res.body.message).not.toBe(MALFORMED_MESSAGE);
  });

  it.each([
    ["an empty object", "{}"],
    ["an empty array", "[]"],
    ["whitespace padding", `  \n{"email": "a@b.co"}\t `],
    ["unicode", `{"name": "Zoë 😀", "email": "a@b.co"}`],
  ])("accepts %s as syntactically valid (route validation decides the rest)", async (_label, raw) => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(raw);

    expect(res.status).toBe(400);
    expect(res.body.message).not.toBe(MALFORMED_MESSAGE);
    expect(res.body.success).toBe(false);
  });

  it("does not parse a body that is not declared as JSON", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "text/plain")
      .send("{ this is not json");

    expect(res.body.message).not.toBe(MALFORMED_MESSAGE);
  });
});

describe("oversized JSON", () => {
  const oversized = JSON.stringify({ email: "a@b.co", padding: "x".repeat(20_000) });

  it("is still refused with 413 and the original message", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(oversized);

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ success: false, message: "request entity too large" });
  });

  it("is refused with 413 even when the oversized body is also malformed", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(`{"padding": "${"x".repeat(20_000)}`);

    expect(res.status).toBe(413);
    expect(res.body.message).toBe("request entity too large");
  });

  it("is still logged by the central handler, as before", async () => {
    const spies = spyOnAllConsoleOutput();

    await request(app).post("/api/auth/login").set("Content-Type", "application/json").send(oversized);

    expect(spies[0]).toHaveBeenCalledTimes(1); // console.error
  });
});

describe("other errors keep their existing handling", () => {
  it("keeps other body-parser errors (415 unsupported charset)", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json; charset=utf-99")
      .send("{}");

    expect(res.status).toBe(415);
    expect(res.body.success).toBe(false);
    expect(res.body.message).not.toBe(MALFORMED_MESSAGE);
  });

  // The error handler in isolation, with errors thrown by "application code".
  const harness = express();
  harness.get("/plain", () => {
    throw new Error("db password=hunter2 host=10.1.2.3");
  });
  harness.get("/syntax", () => {
    // An app-level JSON.parse failure is NOT a malformed request body.
    JSON.parse("{ oops");
  });
  harness.get("/not-found", () => {
    throw Object.assign(new Error("Thing not found."), { status: 404 });
  });
  harness.get("/teapot", () => {
    throw Object.assign(new Error("short and stout"), { status: 418 });
  });
  harness.get("/bad-status", () => {
    throw Object.assign(new Error("odd"), { status: 99 });
  });
  harness.get("/tagged", () => {
    // Shaped like body-parser's malformed-JSON error, carrying leaky details.
    throw Object.assign(new SyntaxError(`Unexpected token } in JSON at position 9: ${MARKER}`), {
      status: 400,
      type: "entity.parse.failed",
      body: `{"password": "${MARKER}"`,
    });
  });
  harness.use(errorHandler);

  it("returns a generic 500 for an unexpected error", async () => {
    const res = await request(harness).get("/plain");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, message: "Internal server error." });
  });

  it("does not mistake an application SyntaxError for a malformed request", async () => {
    const res = await request(harness).get("/syntax");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, message: "Internal server error." });
  });

  it("passes through the status and message of other 4xx errors", async () => {
    const missing = await request(harness).get("/not-found");
    const teapot = await request(harness).get("/teapot");

    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ success: false, message: "Thing not found." });
    expect(teapot.status).toBe(418);
    expect(teapot.body).toEqual({ success: false, message: "short and stout" });
  });

  it("falls back to 500 for an out-of-range status", async () => {
    const res = await request(harness).get("/bad-status");

    expect(res.status).toBe(500);
    expect(res.body.message).toBe("Internal server error.");
  });

  it("logs unexpected errors as before", async () => {
    const spies = spyOnAllConsoleOutput();

    await request(harness).get("/plain");

    expect(spies[0]).toHaveBeenCalledTimes(1);
  });

  it("replaces and does not echo a body-parser parse error's message, body, or type", async () => {
    const spies = spyOnAllConsoleOutput();

    const res = await request(harness).get("/tagged");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: MALFORMED_MESSAGE });
    expect(res.text).not.toContain(MARKER);
    expect(loggedText(spies)).not.toContain(MARKER);
  });
});
