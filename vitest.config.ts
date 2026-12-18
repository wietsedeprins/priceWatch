import { defineConfig } from "vitest/config";

// Unit tests: no network, no database, no paid APIs.
export default defineConfig({
  resolve: { conditions: ["development"] },
  ssr: { resolve: { conditions: ["development"] } },
  test: {
    include: [
      "{apps,packages,mcp}/*/src/**/*.test.ts",
      "{apps,packages,mcp}/*/tests/**/*.test.ts",
      "infrastructure/scripts/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**"],
    environment: "node",
  },
});
