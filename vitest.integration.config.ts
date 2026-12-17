import { defineConfig } from "vitest/config";

// Integration tests: require PostgreSQL and Redis (docker compose -f docker-compose.dev.yml up -d).
export default defineConfig({
  resolve: { conditions: ["development"] },
  ssr: { resolve: { conditions: ["development"] } },
  test: {
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    testTimeout: 20000,
    fileParallelism: false,
  },
});
