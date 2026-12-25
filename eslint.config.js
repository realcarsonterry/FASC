import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // Exclude build artifacts, dependencies, fixtures/, and examples/ (which intentionally
    // contain messy/large/breaking patterns for tests and runnable product demos).
    ignores: ["dist/**", "node_modules/**", "fixtures/**", "examples/**"],
  },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: ["**/*.ts", "**/*.mts", "**/*.cts"],
  })),
  {
    files: ["**/*.ts", "**/*.mts", "**/*.cts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": "error",
      "no-empty": "error",
      complexity: ["error", 15],
      "max-lines-per-function": [
        "error",
        {
          max: 70,
          skipBlankLines: true,
          skipComments: true,
        },
      ],
      "max-lines": [
        "error",
        {
          max: 350,
          skipBlankLines: true,
          skipComments: true,
        },
      ],
    },
  },
  {
    files: ["**/public.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ExportAllDeclaration",
          message:
            "public.ts must not use `export *`; explicitly declare every exported symbol.",
        },
      ],
    },
  },
  {
    files: ["tests/**/*.ts", "**/*.test.ts"],
    rules: {
      "max-lines": "off",
      "max-lines-per-function": "off",
    },
  },
);
