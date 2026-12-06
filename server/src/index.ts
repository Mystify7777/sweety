
import app from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";

let isShuttingDown = false;

const server = app.listen(env.PORT, async () => {
  console.log(`Sweety API listening on port ${env.PORT}`);
});

async function shutdown(signal: string) {
  if (isShuttingDown) return;

  isShuttingDown = true;
  console.log(`${signal} received. Shutting down gracefully...`);

  server.close(async (error) => {
    if (error) {
      console.error("HTTP server shutdown failed:", error);
      process.exitCode = 1;
    }

    try {
      await prisma.$disconnect();
      console.log("Database connection closed.");
    } catch (disconnectError) {
      console.error("Database shutdown failed:", disconnectError);
      process.exitCode = 1;
    }
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
