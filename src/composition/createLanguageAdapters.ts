import type { LanguageAdapter } from "../languages/contracts/public.js";
import { createGoLanguageAdapter } from "../languages/go/public.js";
import { createPythonLanguageAdapter } from "../languages/python/public.js";
import { createLanguageRegistry } from "../languages/registry/public.js";
import type { LanguageRegistry } from "../languages/registry/public.js";
import {
  createJavaScriptLanguageAdapter,
  createTypeScriptLanguageAdapter,
} from "../languages/typescript/public.js";
import type { TypeScriptLanguageAdapterOptions } from "../languages/typescript/public.js";
import { createTreeSitterRuntime } from "../platform/treesitter/index.js";

export interface CreateLanguageRegistryOptions {
  readonly languageAdapters?: readonly LanguageAdapter[];
  readonly typescript?: TypeScriptLanguageAdapterOptions;
}

export interface ManagedLanguageRegistry {
  readonly registry: LanguageRegistry;
  dispose(): Promise<void>;
}

async function disposeOwnedResources(
  ownedAdapters: readonly LanguageAdapter[],
  ownedRuntime: ReturnType<typeof createTreeSitterRuntime> | null,
): Promise<void> {
  let firstError: unknown = null;
  for (const adapter of ownedAdapters) {
    try {
      await adapter.dispose?.();
    } catch (error: unknown) {
      if (firstError === null) {
        firstError = error;
      }
    }
  }
  if (ownedRuntime !== null) {
    try {
      ownedRuntime.dispose();
    } catch (error: unknown) {
      if (firstError === null) {
        firstError = error;
      }
    }
  }
  if (firstError !== null) {
    throw firstError;
  }
}

export function buildManagedLanguageRegistry(
  options?: CreateLanguageRegistryOptions,
): ManagedLanguageRegistry {
  const hasExternalAdapters = options?.languageAdapters !== undefined;
  const ownedRuntime = hasExternalAdapters ? null : createTreeSitterRuntime();
  const adapters =
    options?.languageAdapters ?? [
      createTypeScriptLanguageAdapter(options?.typescript),
      createJavaScriptLanguageAdapter(),
      createPythonLanguageAdapter(
        ownedRuntime !== null ? { treeSitterRuntime: ownedRuntime } : undefined,
      ),
      createGoLanguageAdapter(
        ownedRuntime !== null ? { treeSitterRuntime: ownedRuntime } : undefined,
      ),
    ];
  const created = createLanguageRegistry(adapters);
  if (!created.ok) {
    ownedRuntime?.dispose();
    throw new Error(
      `Failed to initialize language registry [${created.error.code}]: ${created.error.message}`,
    );
  }
  const ownedAdapters = hasExternalAdapters ? [] : adapters;
  let disposePromise: Promise<void> | null = null;
  return {
    registry: created.value,
    dispose(): Promise<void> {
      if (disposePromise === null) {
        disposePromise = disposeOwnedResources(ownedAdapters, ownedRuntime);
      }
      return disposePromise;
    },
  };
}

export function buildLanguageRegistry(options?: CreateLanguageRegistryOptions): LanguageRegistry {
  return buildManagedLanguageRegistry(options).registry;
}
