import { describe, expect, it } from "vitest";

import { makeActor, seedReading } from "./support.js";
import { readingCalls, reportsFor } from "../reports/support.js";

describe("role authorization foundation", () => {
  it.each(["DOCTOR", "ADMIN"] as const)(
    "%s cannot use patient reading or report endpoints",
    async (role) => {
      const actor = makeActor(role, role);
      seedReading(actor, { date: "2026-12-07", value: 333 });

      const readingResponse = await actor.api.list();
      const reportResponse = await reportsFor(actor.token).get();

      expect(readingResponse.status).toBe(403);
      expect(reportResponse.status).toBe(403);
      expect(readingCalls().findMany).toBe(0);
      expect(readingCalls().aggregate).toBe(0);
    },
  );
});
