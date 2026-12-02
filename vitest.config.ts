import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["tests/globalSetup.ts"],
    include: ["tests/**/*.test.ts"],
    exclude: ["fixtures/**", "dist/**", "node_modules/**"],
  },
});
