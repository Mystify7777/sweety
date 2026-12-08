import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(async (_args: Prisma.UserFindManyArgs): Promise<unknown[]> => []),
}));
vi.mock("../../src/lib/prisma.js", () => ({ prisma: { user: { findMany: mocks.findMany } } }));
import { doctorSearchSchema } from "../../src/modules/assignments/assignment.schemas.js";
import { searchDoctorsHandler } from "../../src/modules/assignments/assignments.controller.js";

function createApp() {
  const app = express();
  app.get("/doctors", (req, res, next) => {
    Object.assign(req, { auth: { userId: "patient-id" } });
    void searchDoctorsHandler(req, res, next);
  });
  return app;
}

function configureDoctors(rows: unknown[]) {
  mocks.findMany.mockResolvedValue(rows);
}

describe("doctor directory search", () => {
  beforeEach(() => {
    mocks.findMany.mockReset();
    configureDoctors([]);
  });

  it.each([undefined, "", "   "]) ("accepts omitted or blank search query %s", (query) => {
    expect(doctorSearchSchema.parse(query === undefined ? {} : { query })).toEqual({ query: "" });
  });

  it("rejects one-character search queries", () => {
    expect(doctorSearchSchema.safeParse({ query: "a" }).success).toBe(false);
  });

  it("returns approved active doctors for initial directory loading", async () => {
    configureDoctors([
      { id: "doctor-1", doctorApplication: { professionalName: "Alex Rivera", registrationNumber: "R1", issuingCouncil: "Council", qualification: "MD" } },
    ]);

    const response = await request(createApp()).get("/doctors");

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ doctors: [{ id: "doctor-1", professionalName: "Alex Rivera", registrationNumber: "R1", issuingCouncil: "Council", qualification: "MD" }] });
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        role: "DOCTOR",
        doctorProfile: { is: { status: "ACTIVE" } },
        doctorApplication: { is: { status: "APPROVED" } },
      },
      take: 30,
    }));
  });

  it("trims and applies case-insensitive name matching while retaining eligibility filters", async () => {
    const app = createApp();
    await request(app).get("/doctors?query=%20aLeX%20");

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        role: "DOCTOR",
        doctorProfile: { is: { status: "ACTIVE" } },
        doctorApplication: { is: { status: "APPROVED", professionalName: { contains: "aLeX", mode: "insensitive" } } },
      },
      take: 30,
    }));
  });

  it("returns an empty doctors array when no names match", async () => {
    const response = await request(createApp()).get("/doctors?query=Nobody");

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ doctors: [] });
  });

  it("uses one eligibility filter that excludes suspended, pending and rejected doctors", async () => {
    configureDoctors([]);
    const response = await request(createApp()).get("/doctors");

    expect(response.body.data).toEqual({ doctors: [] });
    const args = mocks.findMany.mock.calls[0]?.[0];
    expect(args?.where).toMatchObject({
      role: "DOCTOR",
      doctorProfile: { is: { status: "ACTIVE" } },
      doctorApplication: { is: { status: "APPROVED" } },
    });
  });
});
