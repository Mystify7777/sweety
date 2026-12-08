import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import app from "../../src/app.js";
import { bearer, expectErrorEnvelope, seedUser, signToken } from "../helpers/auth.js";
import { fakePrisma } from "../helpers/fake-prisma.js";

// The shared fake has no `user.findMany`, which only the doctor directory
// uses. Provide one here so these tests can see exactly what the service asks
// the database for.
const findMany = vi.fn();
Object.assign(fakePrisma.user, { findMany });

const application = {
  professionalName: "Dr. Asha Rao",
  registrationNumber: "REG-1001",
  issuingCouncil: "National Medical Commission",
  qualification: "MBBS, MD",
};
const row = { id: "5f0f0f0f-0000-4000-8000-000000000001", doctorApplication: application };

const ACTIVE_DOCTORS = { role: "DOCTOR", doctorProfile: { is: { status: "ACTIVE" } } };

function patientToken() {
  return signToken({ sub: seedUser({ role: "PATIENT" }).id });
}

function search(token: string | undefined, query?: Record<string, string>) {
  const req = request(app).get("/api/doctors").query(query ?? {});
  return token === undefined ? req : req.set("Authorization", bearer(token));
}

/** The `where` clause the service sent to the database on its only call. */
function sentWhere() {
  expect(findMany).toHaveBeenCalledTimes(1);
  return findMany.mock.calls[0][0].where;
}

beforeEach(() => {
  findMany.mockReset();
  findMany.mockResolvedValue([row]);
});

describe("GET /api/doctors", () => {
  describe("browsing without a search term", () => {
    it.each([
      ["omitted", undefined],
      ["empty", { query: "" }],
      ["whitespace-only", { query: "   " }],
    ])("lists approved doctors when the query is %s", async (_label, query) => {
      const res = await search(patientToken(), query);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: true, data: { doctors: [{ id: row.id, ...application }] } });
      // Only active doctors who have an application, and no name filter.
      expect(sentWhere()).toEqual({ ...ACTIVE_DOCTORS, doctorApplication: { is: { status: "APPROVED" } } });
    });
  });

  describe("searching by name", () => {
    it("filters case-insensitively on the trimmed name", async () => {
      const res = await search(patientToken(), { query: "  asha  " });

      expect(res.status).toBe(200);
      expect(sentWhere()).toEqual({
        ...ACTIVE_DOCTORS,
        doctorApplication: { is: { status: "APPROVED", professionalName: { contains: "asha", mode: "insensitive" } } },
      });
      expect(res.body.data.doctors).toEqual([{ id: row.id, ...application }]);
    });

    it("accepts the two-character minimum and the 100-character maximum", async () => {
      expect((await search(patientToken(), { query: "as" })).status).toBe(200);
      findMany.mockClear();
      expect((await search(patientToken(), { query: "a".repeat(100) })).status).toBe(200);
    });

    it("returns an empty list, not an error, when nothing matches", async () => {
      findMany.mockResolvedValue([]);

      const res = await search(patientToken(), { query: "nobody" });

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ doctors: [] });
    });

    it("only asks the database for public directory fields", async () => {
      await search(patientToken(), { query: "asha" });

      expect(findMany.mock.calls[0][0].select).toEqual({
        id: true,
        doctorApplication: {
          select: { professionalName: true, registrationNumber: true, issuingCouncil: true, qualification: true },
        },
      });
    });
  });

  describe("validation", () => {
    it.each([
      ["one character", "a"],
      ["one character padded with whitespace", "  a  "],
      ["more than 100 characters", "a".repeat(101)],
    ])("rejects %s without querying the database", async (_label, query) => {
      const res = await search(patientToken(), { query });

      expect(res.status).toBe(400);
      expectErrorEnvelope(res.body);
      expect(findMany).not.toHaveBeenCalled();
    });

    it("explains the minimum length", async () => {
      const res = await search(patientToken(), { query: "a" });

      expect(res.body.message).toMatch(/at least 2 characters/i);
    });
  });

  describe("access", () => {
    it("still requires authentication when browsing", async () => {
      const res = await search(undefined);

      expect(res.status).toBe(401);
      expect(findMany).not.toHaveBeenCalled();
    });

    it("is not available to doctor accounts", async () => {
      const doctor = seedUser({ role: "DOCTOR", email: "doctor@example.com" });

      const res = await search(signToken({ sub: doctor.id }));

      expect(res.status).toBe(403);
      expect(findMany).not.toHaveBeenCalled();
    });
  });
});
