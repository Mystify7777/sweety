import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "src/**/__tests__/**/*.test.ts"],
    exclude: ["tests/postgres/**"],
    setupFiles: ["tests/setup.ts"],
    // bcryptjs is pure JS; hashing in registration/login is intentionally slow.
    testTimeout: 15_000,
    clearMocks: true,
    // Fixed, fake configuration. These override any developer .env because
    // dotenv never overwrites variables that are already set.
    env: {
      NODE_ENV: "test",
      PORT: "5999",
      CLIENT_URL: "http://localhost:5173",
      DATABASE_URL: "postgresql://sweety_test:sweety_test@127.0.0.1:1/sweety_test",
      JWT_SECRET: "test-only-jwt-secret-that-is-at-least-32-chars",
    },
  },
});
