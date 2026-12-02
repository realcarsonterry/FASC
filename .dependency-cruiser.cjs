/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment:
        "Global zero circular dependencies (including implicit cycles through public.ts).",
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: "shared-zero-deps",
      severity: "error",
      comment:
        "shared/ must have zero external dependencies and must not import Node I/O or other layers.",
      from: {
        path: "^src/shared/",
      },
      to: {
        pathNot: "^src/shared/",
      },
    },
    {
      name: "domain-purity",
      severity: "error",
      comment:
        "modules/*/domain/ must stay pure: no node:fs, node:child_process, ts-morph, zod, commander, @modelcontextprotocol/sdk, platform/, adapters/, or composition/.",
      from: {
        path: "^src/modules/[^/]+/domain/",
      },
      to: {
        path: "^(node:)?(fs|child_process)(/|$)|(^|/)node_modules/(ts-morph|zod|commander|@modelcontextprotocol/sdk)(/|$)|^(ts-morph|zod|commander|@modelcontextprotocol/sdk)(/|$)|^src/(platform|adapters|composition)/",
      },
    },
    {
      name: "platform-isolation",
      severity: "error",
      comment:
        "platform/ must not depend on modules/, workflows/, adapters/, or composition/.",
      from: {
        path: "^src/platform/",
      },
      to: {
        path: "^src/(modules|workflows|adapters|composition)/",
      },
    },
    {
      name: "no-cross-module-deep-import",
      severity: "error",
      comment:
        "Cross-module imports between modules/<x> must only target modules/<y>/public.ts (or .js ESM specifier); deep imports are forbidden.",
      from: {
        path: "^src/modules/([^/]+)/",
      },
      to: {
        path: "^src/modules/[^/]+/",
        pathNot: [
          "^src/modules/$1/",
          "^src/modules/[^/]+/public\\.(ts|js)$",
        ],
      },
    },
    {
      name: "no-external-module-deep-import",
      severity: "error",
      comment:
        "Code outside modules/ must only import modules/<x>/public.ts (or .js ESM specifier); deep imports are forbidden.",
      from: {
        path: "^src/",
        pathNot: "^src/modules/",
      },
      to: {
        path: "^src/modules/[^/]+/",
        pathNot: "^src/modules/[^/]+/public\\.(ts|js)$",
      },
    },
    {
      name: "adapters-cli-no-mcp",
      severity: "error",
      comment: "adapters/cli must not import adapters/mcp.",
      from: {
        path: "^src/adapters/cli/",
      },
      to: {
        path: "^src/adapters/mcp/",
      },
    },
    {
      name: "adapters-mcp-no-cli",
      severity: "error",
      comment: "adapters/mcp must not import adapters/cli.",
      from: {
        path: "^src/adapters/mcp/",
      },
      to: {
        path: "^src/adapters/cli/",
      },
    },
    {
      name: "no-import-composition",
      severity: "error",
      comment:
        "Production code outside composition/ must not import composition/.",
      from: {
        path: "^src/",
        pathNot: "^src/composition/",
      },
      to: {
        path: "^src/composition/",
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    // Exclude fixtures/ because it intentionally contains cyclic dependencies, dynamic imports,
    // and messy monolith code used as analysis/refactoring test inputs.
    // Exclude tests/ because test suites verify behavior and architecture guards rather than
    // belonging to the production module graph.
    exclude: {
      path: "^(fixtures|tests|dist)/",
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: "tsconfig.json",
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["module", "main", "types", "typings"],
    },
  },
};
