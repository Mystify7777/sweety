import type { RequestHandler } from "express";

import { prisma } from "../lib/prisma.js";

export type UserRole = "PATIENT" | "DOCTOR" | "ADMIN";

/**
 * Loads the current role from the database for each protected request. Roles
 * are never trusted from JWT claims or caller-controlled request data.
 */
export function requireRole(...allowed: UserRole[]): RequestHandler {
  return async (req, res, next) => {
    const userId = req.auth?.userId;
    if (!userId) {
      res.status(401).json({ success: false, message: "Authentication required." });
      return;
    }

    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { role: true, doctorProfile: { select: { status: true } } },
      });

      if (!user) {
        // Keep the existing patient API behavior for a valid token whose
        // account was deleted: handlers remain scoped to that UUID and can
        // only return empty/not-found results. A missing identity can never
        // enter doctor or administrator routes.
        if (allowed.length === 1 && allowed[0] === "PATIENT") {
          next();
          return;
        }
        res.status(401).json({ success: false, message: "Authentication required." });
        return;
      }

      if (!allowed.includes(user.role as UserRole)) {
        res.status(403).json({ success: false, message: "You are not authorized to access this resource." });
        return;
      }

      if (user.role === "DOCTOR" && user.doctorProfile?.status !== "ACTIVE") {
        res.status(403).json({ success: false, message: "Doctor access is suspended." });
        return;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
