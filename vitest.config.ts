import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["tests/globalSetup.ts"],
    testTimeout: 30_000,
    include: ["tests/**/*.test.ts"],
    exclude: ["fixtures/**", "dist/**", "node_modules/**"],
  },
});
