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
        "modules/*/domain/ must stay pure: only src/shared/, same-module domain/, or type-only imports from src/languages/contracts/public.ts are allowed.",
      from: {
        path: "^src/modules/([^/]+)/domain/",
      },
      to: {
        pathNot: [
          "^src/shared/",
          "^src/modules/$1/domain/",
          "^src/languages/contracts/public\\.(ts|js)$",
        ],
      },
    },
    {
      name: "domain-contracts-type-only",
      severity: "error",
      comment:
        "modules/*/domain/ must only perform type-only imports from src/languages/contracts/public.ts (zero runtime coupling).",
      from: {
        path: "^src/modules/[^/]+/domain/",
      },
      to: {
        path: "^src/languages/contracts/public\\.(ts|js)$",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "languages-contracts-purity",
      severity: "error",
      comment:
        "src/languages/contracts/ is the single source of truth for cross-language DTOs and ports; only src/shared/ and internal contract files are allowed.",
      from: {
        path: "^src/languages/contracts/",
      },
      to: {
        pathNot: ["^src/shared/", "^src/languages/contracts/"],
      },
    },
    {
      name: "languages-registry-isolation",
      severity: "error",
      comment:
        "src/languages/registry/ must only depend on src/shared/, src/languages/contracts/public.ts, and itself; concrete language packages must be registered from composition/.",
      from: {
        path: "^src/languages/registry/",
      },
      to: {
        pathNot: [
          "^src/shared/",
          "^src/languages/contracts/public\\.(ts|js)$",
          "^src/languages/registry/",
        ],
      },
    },
    {
      name: "no-languages-deep-import",
      severity: "error",
      comment:
        "Code outside src/languages/ must only import src/languages/<pkg>/public.ts (or .js ESM specifier); deep imports are forbidden.",
      from: {
        path: "^src/",
        pathNot: "^src/languages/",
      },
      to: {
        path: "^src/languages/[^/]+/",
        pathNot: "^src/languages/[^/]+/public\\.(ts|js)$",
      },
    },
    {
      name: "no-languages-cross-pkg-deep-import",
      severity: "error",
      comment:
        "Cross-package imports between src/languages/<pkgA>/ and src/languages/<pkgB>/ must only target public.ts (or .js ESM specifier); deep imports are forbidden.",
      from: {
        path: "^src/languages/([^/]+)/",
      },
      to: {
        path: "^src/languages/[^/]+/",
        pathNot: [
          "^src/languages/$1/",
          "^src/languages/[^/]+/public\\.(ts|js)$",
        ],
      },
    },
    {
      name: "no-core-import-concrete-language",
      severity: "error",
      comment:
        "Only composition/ may import concrete language packages under src/languages/<lang>/; Core layers must depend solely on contracts/public.ts or injected ports.",
      from: {
        path: "^src/(shared|platform|modules|workflows|adapters)/",
      },
      to: {
        path: "^src/languages/(?!contracts/|registry/)[^/]+/",
      },
    },
    {
      name: "no-language-import-modules",
      severity: "error",
      comment:
        "src/languages/ must only extract raw language facts and must never import modules/, workflows/, adapters/, or composition/.",
      from: {
        path: "^src/languages/",
      },
      to: {
        path: "^src/(modules|workflows|adapters|composition)/",
      },
    },
    {
      name: "no-cross-language-import",
      severity: "error",
      comment:
        "Concrete language packages under src/languages/<lang>/ must not import each other.",
      from: {
        path: "^src/languages/(?!contracts/|registry/)([^/]+)/",
      },
      to: {
        path: "^src/languages/(?!contracts/|registry/)[^/]+/",
        pathNot: "^src/languages/$1/",
      },
    },
    {
      name: "no-language-runtime-upward-import",
      severity: "error",
      comment:
        "Within src/languages/<lang>/, runtime/ is the lowest internal layer and may only depend on itself, src/shared/, src/platform/, and src/languages/contracts/public.ts.",
      from: {
        path: "^src/languages/(?!contracts/|registry/)([^/]+)/runtime/",
      },
      to: {
        path: "^src/",
        pathNot: [
          "^src/languages/$1/runtime/",
          "^src/shared/",
          "^src/platform/",
          "^src/languages/contracts/public\\.(ts|js)$",
        ],
      },
    },
    {
      name: "no-language-subdomain-mesh",
      severity: "error",
      comment:
        "Any non-runtime subdomain under src/languages/<lang>/<subA>/ may only depend on same-language <subA>/, runtime/, src/shared/, src/platform/, and src/languages/contracts/public.ts.",
      from: {
        path: "^src/languages/(?!contracts/|registry/)([^/]+)/(?!runtime/)([^/]+)/",
      },
      to: {
        path: "^src/",
        pathNot: [
          "^src/languages/$1/$2/",
          "^src/languages/$1/runtime/",
          "^src/shared/",
          "^src/platform/",
          "^src/languages/contracts/public\\.(ts|js)$",
        ],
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
      name: "modules-layer-isolation",
      severity: "error",
      comment: "modules/ must not depend on workflows/ or adapters/.",
      from: {
        path: "^src/modules/",
      },
      to: {
        path: "^src/(workflows|adapters)/",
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
      name: "no-unregistered-cross-module-import",
      severity: "error",
      comment:
        "Cross-module imports between modules/<A> and modules/<B>/public.ts must be explicitly registered in ARCHITECTURE.md and allowed here (currently none).",
      from: {
        path: "^src/modules/([^/]+)/",
      },
      to: {
        path: "^src/modules/[^/]+/public\\.(ts|js)$",
        pathNot: "^src/modules/$1/",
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
      name: "workflows-layer-isolation",
      severity: "error",
      comment: "workflows/ must not depend on platform/ or adapters/.",
      from: {
        path: "^src/workflows/",
      },
      to: {
        path: "^src/(platform|adapters)/",
      },
    },
    {
      name: "adapters-no-platform",
      severity: "error",
      comment: "adapters/ must not import platform/ directly.",
      from: {
        path: "^src/adapters/",
      },
      to: {
        path: "^src/platform/",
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
      name: "no-direct-write-module-runtime-import",
      severity: "error",
      comment:
        "Runtime (non-type-only) imports of write modules (patching and language transforms) are restricted to composition/ and their owning module/package entrypoint so write operations cannot bypass Sandbox transactions.",
      from: {
        path: "^src/",
        pathNot: [
          "^src/composition/",
          "^src/modules/patching/",
          "^src/languages/[^/]+/transforms/",
          "^src/languages/[^/]+/public\\.(ts|js)$",
        ],
      },
      to: {
        path: "^src/(modules/patching|languages/[^/]+/transforms)/",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "no-ts-morph-outside-ts-language",
      severity: "error",
      comment:
        "ts-morph and typescript compiler APIs must be encapsulated strictly inside src/languages/typescript/.",
      from: {
        path: "^src/",
        pathNot: "^src/languages/typescript/",
      },
      to: {
        path: "(^|/)node_modules/(ts-morph|typescript)(/|$)|^(ts-morph|typescript)(/|$)",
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
    {
      name: "integrations-isolation",
      severity: "error",
      comment:
        "External tool integration subpackages under src/integrations/<pkg>/ may only depend on their own subpackage, src/shared/, src/platform/, and src/languages/contracts/public.ts.",
      from: {
        path: "^src/integrations/([^/]+)/",
      },
      to: {
        path: "^src/",
        pathNot: [
          "^src/integrations/$1/",
          "^src/shared/",
          "^src/platform/",
          "^src/languages/contracts/public\\.(ts|js)$",
        ],
      },
    },
    {
      name: "integrations-root-isolation",
      severity: "error",
      comment:
        "Top-level files directly under src/integrations/ may only depend on src/shared/, src/platform/, and src/languages/contracts/public.ts.",
      from: {
        path: "^src/integrations/[^/]+$",
      },
      to: {
        path: "^src/",
        pathNot: [
          "^src/shared/",
          "^src/platform/",
          "^src/languages/contracts/public\\.(ts|js)$",
        ],
      },
    },
    {
      name: "no-core-import-integrations",
      severity: "error",
      comment:
        "Only composition/ (and same-package files inside src/integrations/) may import src/integrations/; core layers, modules, workflows, adapters, and concrete language packages must depend on languages/contracts/public.ts.",
      from: {
        path: "^src/",
        pathNot: ["^src/composition/", "^src/integrations/"],
      },
      to: {
        path: "^src/integrations/",
      },
    },
    {
      name: "no-integrations-deep-import",
      severity: "error",
      comment:
        "Code outside src/integrations/ may only import src/integrations/<pkg>/public.ts (or .js ESM specifier); deep imports and root file imports are forbidden.",
      from: {
        path: "^src/",
        pathNot: "^src/integrations/",
      },
      to: {
        path: "^src/integrations/",
        pathNot: "^src/integrations/[^/]+/public\\.(ts|js)$",
      },
    },
    {
      name: "adapters-contracts-isolation",
      severity: "error",
      comment:
        "src/adapters/contracts/ is the shared CLI/MCP input contract directory; it may only depend on itself, src/shared/, and the approved public entrypoints of src/languages/contracts/ and src/modules/patching/.",
      from: {
        path: "^src/adapters/contracts/",
      },
      to: {
        path: "^src/",
        pathNot: [
          "^src/adapters/contracts/",
          "^src/shared/",
          "^src/languages/contracts/public\\.(ts|js)$",
          "^src/modules/patching/public\\.(ts|js)$",
        ],
      },
    },
    {
      name: "adapters-contracts-type-only",
      severity: "error",
      comment:
        "src/adapters/contracts/ may only reference src/languages/contracts/public.ts and src/modules/patching/public.ts through type-only imports so the shared schema carries zero runtime coupling.",
      from: {
        path: "^src/adapters/contracts/",
      },
      to: {
        path: "^src/(languages/contracts|modules/patching)/public\\.(ts|js)$",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "no-core-import-adapters-contracts",
      severity: "error",
      comment:
        "Only src/adapters/ may import src/adapters/contracts/; shared/, platform/, languages/, modules/, workflows/, and composition/ must stay on their own contracts.",
      from: {
        path: "^src/",
        pathNot: "^src/adapters/",
      },
      to: {
        path: "^src/adapters/contracts/",
      },
    },
    {
      name: "no-adapters-contracts-deep-import",
      severity: "error",
      comment:
        "Code outside src/adapters/contracts/ may only import src/adapters/contracts/public.ts (or .js ESM specifier); deep imports are forbidden.",
      from: {
        path: "^src/",
        pathNot: "^src/adapters/contracts/",
      },
      to: {
        path: "^src/adapters/contracts/",
        pathNot: "^src/adapters/contracts/public\\.(ts|js)$",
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
      path: "^(fixtures|examples|tests|dist)/",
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
