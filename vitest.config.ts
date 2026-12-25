import { defineConfig } from "vitest/config";

// `npm run test:coverage` passes `--maxWorkers=4` (see package.json) because v8 instrumentation roughly doubles
// per-test cost (measured 36.0s -> 72.6s on the two heaviest E2E files), which pushed subprocess/temp-git E2E
// tests past their own timeouts at this 24-core host's default parallelism; capped run measured green. `npm test` is untouched.

export default defineConfig({
  test: {
    globalSetup: ["tests/globalSetup.ts"],
    testTimeout: 30_000,
    include: ["tests/**/*.test.ts"],
    exclude: ["fixtures/**", "examples/**", "dist/**", "node_modules/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/public.ts",
        "src/**/index.ts",
        "src/**/types.ts",
        "src/**/ports.ts",
        "src/**/*Types.ts",
        "src/composition/*Entry.ts",
      ],
      thresholds: {
        // Conservative global floor (CLI/MCP subprocess E2E runs compiled dist/ outside parent V8 coverage)
        lines: 75,
        statements: 75,
        branches: 62,
        functions: 82,
        // Stricter anti-regression thresholds on core write/transaction/patching modules
        "src/modules/sandbox/**": {
          lines: 78,
          statements: 78,
          branches: 64,
          functions: 88,
        },
        "src/modules/patching/**": {
          lines: 85,
          statements: 85,
          branches: 75,
          functions: 92,
        },
        "src/languages/typescript/transforms/**": {
          lines: 80,
          statements: 80,
          branches: 70,
          functions: 90,
        },
        "src/workflows/execute-safe-step/**": {
          lines: 80,
          statements: 80,
          branches: 70,
          functions: 88,
        },
        "src/languages/registry/**": {
          lines: 80,
          statements: 80,
          branches: 70,
          functions: 85,
        },
        "src/languages/python/**": {
          lines: 78,
          statements: 78,
          branches: 65,
          functions: 85,
        },
        "src/languages/go/**": {
          lines: 78,
          statements: 78,
          branches: 65,
          functions: 85,
        },
        "src/modules/sarif/**": {
          lines: 78,
          statements: 78,
          branches: 65,
          functions: 85,
        },
        "src/integrations/**": {
          lines: 78,
          statements: 78,
          branches: 65,
          functions: 85,
        },
        "src/modules/verification/**": {
          lines: 78,
          statements: 78,
          branches: 65,
          functions: 85,
        },
      },
    },
  },
});
