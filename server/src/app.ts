
import express from "express";
import cors from "cors";
import helmet from "helmet";

import { env } from "./config/env.js";
import healthRoutes from "./routes/health.routes.js";
import {
  errorHandler,
  notFoundHandler,
} from "./middleware/error.middleware.js";
import authRoutes from "./routes/auth.routes.js";
import authMeRoutes from "./routes/auth.me.routes.js";
import readingsRoutes from "./routes/readings.routes.js";
import reportsRoutes from "./routes/reports.routes.js";
import adminRoutes, { doctorApplicationsRouter } from "./routes/governance.routes.js";
import doctorDirectoryRoutes, { patientInvitationsRouter } from "./routes/assignments.routes.js";
import assignmentsRoutes from "./routes/assignments.routes.js";
import doctorDataRoutes from "./routes/doctor-data.routes.js";
import notificationsRoutes from "./routes/notifications.routes.js";

const app = express();

app.disable("x-powered-by");

app.use(helmet());

app.use(
  cors({
    origin: env.CLIENT_URL,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    credentials: true,
  }),
);

app.use(express.json({ limit: "10kb" }));

app.use("/api/health", healthRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/auth", authMeRoutes);
app.use("/api/readings", readingsRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/doctor-applications", doctorApplicationsRouter);
app.use("/api/admin", adminRoutes);
app.use("/api/doctors", doctorDirectoryRoutes);
app.use("/api/patient-invitations", patientInvitationsRouter);
app.use("/api/doctor-assignments", assignmentsRoutes);
app.use("/api/doctor", doctorDataRoutes);
app.use("/api/notifications", notificationsRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
