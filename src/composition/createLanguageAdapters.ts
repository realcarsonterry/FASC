import type { LanguageAdapter } from "../languages/contracts/public.js";
import { createGoLanguageAdapter } from "../languages/go/public.js";
import { createPythonLanguageAdapter } from "../languages/python/public.js";
import { createLanguageRegistry } from "../languages/registry/public.js";
import type { LanguageRegistry } from "../languages/registry/public.js";
import { createTypeScriptLanguageAdapter } from "../languages/typescript/public.js";

export interface CreateLanguageRegistryOptions {
  readonly languageAdapters?: readonly LanguageAdapter[];
}

export function buildLanguageRegistry(options?: CreateLanguageRegistryOptions): LanguageRegistry {
  const adapters = options?.languageAdapters ?? [
    createTypeScriptLanguageAdapter(),
    createPythonLanguageAdapter(),
    createGoLanguageAdapter(),
  ];
  const created = createLanguageRegistry(adapters);
  if (!created.ok) {
    throw new Error(
      `Failed to initialize language registry [${created.error.code}]: ${created.error.message}`,
    );
  }
  return created.value;
}
