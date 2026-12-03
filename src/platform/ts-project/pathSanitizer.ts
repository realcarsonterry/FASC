import crypto from "node:crypto";
import { ts } from "ts-morph";
import type { CompilerOptions } from "ts-morph";

export interface SemanticCompilerOptionsSnapshot {
  readonly target: string | null;
  readonly module: string | null;
  readonly moduleResolution: string | null;
  readonly jsx: string | null;
  readonly lib: readonly string[];
  readonly strict: boolean | null;
  readonly noImplicitAny: boolean | null;
  readonly strictNullChecks: boolean | null;
  readonly strictFunctionTypes: boolean | null;
  readonly strictBindCallApply: boolean | null;
  readonly strictPropertyInitialization: boolean | null;
  readonly noUncheckedIndexedAccess: boolean | null;
  readonly exactOptionalPropertyTypes: boolean | null;
  readonly noImplicitOverride: boolean | null;
  readonly useUnknownInCatchVariables: boolean | null;
  readonly verbatimModuleSyntax: boolean | null;
  readonly isolatedModules: boolean | null;
  readonly allowImportingTsExtensions: boolean | null;
  readonly esModuleInterop: boolean | null;
  readonly resolveJsonModule: boolean | null;
  readonly skipLibCheck: boolean | null;
}

export interface CompilerOptionsFingerprint {
  readonly hash: string;
  readonly options: SemanticCompilerOptionsSnapshot;
}

function toBooleanOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function toEnumName<T extends Record<string, string | number>>(
  enumObj: T,
  value: number | undefined,
): string | null {
  if (value === undefined) {
    return null;
  }
  const name = enumObj[value];
  return typeof name === "string" ? name : String(value);
}

function normalizeLibList(lib: readonly string[] | undefined): readonly string[] {
  if (lib === undefined) {
    return [];
  }
  return [...lib].map((entry) => entry.toLowerCase()).sort();
}

export function computeCompilerOptionsFingerprint(
  compilerOptions: CompilerOptions,
): CompilerOptionsFingerprint {
  const options: SemanticCompilerOptionsSnapshot = {
    target: toEnumName(ts.ScriptTarget, compilerOptions.target),
    module: toEnumName(ts.ModuleKind, compilerOptions.module),
    moduleResolution: toEnumName(ts.ModuleResolutionKind, compilerOptions.moduleResolution),
    jsx: toEnumName(ts.JsxEmit, compilerOptions.jsx),
    lib: normalizeLibList(compilerOptions.lib),
    strict: toBooleanOrNull(compilerOptions.strict),
    noImplicitAny: toBooleanOrNull(compilerOptions.noImplicitAny),
    strictNullChecks: toBooleanOrNull(compilerOptions.strictNullChecks),
    strictFunctionTypes: toBooleanOrNull(compilerOptions.strictFunctionTypes),
    strictBindCallApply: toBooleanOrNull(compilerOptions.strictBindCallApply),
    strictPropertyInitialization: toBooleanOrNull(compilerOptions.strictPropertyInitialization),
    noUncheckedIndexedAccess: toBooleanOrNull(compilerOptions.noUncheckedIndexedAccess),
    exactOptionalPropertyTypes: toBooleanOrNull(compilerOptions.exactOptionalPropertyTypes),
    noImplicitOverride: toBooleanOrNull(compilerOptions.noImplicitOverride),
    useUnknownInCatchVariables: toBooleanOrNull(compilerOptions.useUnknownInCatchVariables),
    verbatimModuleSyntax: toBooleanOrNull(compilerOptions.verbatimModuleSyntax),
    isolatedModules: toBooleanOrNull(compilerOptions.isolatedModules),
    allowImportingTsExtensions: toBooleanOrNull(compilerOptions.allowImportingTsExtensions),
    esModuleInterop: toBooleanOrNull(compilerOptions.esModuleInterop),
    resolveJsonModule: toBooleanOrNull(compilerOptions.resolveJsonModule),
    skipLibCheck: toBooleanOrNull(compilerOptions.skipLibCheck),
  };

  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(options))
    .digest("hex")
    .slice(0, 16);

  return { hash, options };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildRootPathPattern(canonicalRoot: string): RegExp | null {
  const normalized = canonicalRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalized.length === 0) {
    return null;
  }
  const segments = normalized.split("/").map((segment) => escapeRegExp(segment));
  const joined = segments.join("[/\\\\]+");
  const flags = process.platform === "win32" ? "gi" : "g";
  return new RegExp(`${joined}([/\\\\]+([^"'\\s),;:\\]}]+))?`, flags);
}

export function sanitizeWorkspacePathsInText(
  text: string,
  canonicalRoot: string,
  additionalRedactedRoots: readonly string[] = [],
): string {
  let sanitized = text.replaceAll("\r\n", "\n");
  const rootPattern = buildRootPathPattern(canonicalRoot);
  if (rootPattern !== null) {
    sanitized = sanitized.replace(
      rootPattern,
      (_match, _sepAndRest, relativePart: string | undefined) => {
        if (relativePart === undefined || relativePart.length === 0) {
          return "<workspace>";
        }
        return relativePart.replaceAll("\\", "/");
      },
    );
  }

  const orderedExtraRoots = [...additionalRedactedRoots].sort((a, b) => b.length - a.length);
  for (const extraRoot of orderedExtraRoots) {
    const extraPattern = buildRootPathPattern(extraRoot);
    if (extraPattern === null) {
      continue;
    }
    sanitized = sanitized.replace(
      extraPattern,
      (_match, _sepAndRest, relativePart: string | undefined) => {
        if (relativePart === undefined || relativePart.length === 0) {
          return "<readonly-deps>/node_modules";
        }
        return `<readonly-deps>/node_modules/${relativePart.replaceAll("\\", "/")}`;
      },
    );
  }

  return sanitized;
}
