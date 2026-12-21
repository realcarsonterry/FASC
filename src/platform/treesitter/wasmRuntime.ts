import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Language, Parser } from "web-tree-sitter";
import type { Node as SyntaxNode, Tree } from "web-tree-sitter";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";

export type TreeSitterGrammarKey = "python" | "go";

export type TreeSitterErrorCode =
  | "WASM_INIT_FAILED"
  | "GRAMMAR_ASSET_NOT_FOUND"
  | "GRAMMAR_LOAD_FAILED"
  | "PARSE_FAILED"
  | "TREE_DISPOSED"
  | "RUNTIME_DISPOSED";

export interface TreeSitterError {
  readonly code: TreeSitterErrorCode;
  readonly message: string;
}

export type GrammarWasmSource = "override" | "bundled_dist" | "dev_package";

export interface ResolvedGrammarWasm {
  readonly path: string;
  readonly source: GrammarWasmSource;
}

export interface ManagedSyntaxTree {
  readonly grammar: TreeSitterGrammarKey;
  readonly sourceText: string;
  readonly rootNode: SyntaxNode;
  readonly hasError: boolean;
  readonly isDisposed: boolean;
  dispose(): void;
}

export interface TreeSitterRuntimeOptions {
  readonly grammarPathOverrides?: Readonly<Partial<Record<TreeSitterGrammarKey, string>>>;
}

export interface TreeSitterRuntime {
  readonly isDisposed: boolean;
  ensureInitialized(): Promise<Result<void, TreeSitterError>>;
  resolveGrammarWasmPath(
    grammar: TreeSitterGrammarKey,
  ): Result<ResolvedGrammarWasm, TreeSitterError>;
  loadLanguage(grammar: TreeSitterGrammarKey): Promise<Result<Language, TreeSitterError>>;
  parseSource(
    grammar: TreeSitterGrammarKey,
    sourceText: string,
  ): Promise<Result<ManagedSyntaxTree, TreeSitterError>>;
  dispose(): void;
}

interface RuntimeState {
  disposed: boolean;
  initPromise: Promise<Result<void, TreeSitterError>> | null;
  readonly languageCache: Map<TreeSitterGrammarKey, Promise<Result<Language, TreeSitterError>>>;
  readonly activeTrees: Set<ManagedSyntaxTree>;
  readonly grammarPathOverrides:
    | Readonly<Partial<Record<TreeSitterGrammarKey, string>>>
    | undefined;
}

const GRAMMAR_FILENAMES: Readonly<Record<TreeSitterGrammarKey, string>> = {
  python: "tree-sitter-python.wasm",
  go: "tree-sitter-go.wasm",
};

const moduleRequire = createRequire(import.meta.url);

function makeError(code: TreeSitterErrorCode, message: string): TreeSitterError {
  return { code, message };
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveCoreWasmPath(): Result<string, TreeSitterError> {
  try {
    return ok(moduleRequire.resolve("web-tree-sitter/tree-sitter.wasm"));
  } catch (error: unknown) {
    return err(makeError("WASM_INIT_FAILED", `Unable to resolve web-tree-sitter core WASM: ${errorDetail(error)}`));
  }
}

function resolveGrammarWasm(
  grammar: TreeSitterGrammarKey,
  overrides?: Readonly<Partial<Record<TreeSitterGrammarKey, string>>>,
): Result<ResolvedGrammarWasm, TreeSitterError> {
  const overridePath = overrides?.[grammar];
  if (overridePath !== undefined) {
    return fs.existsSync(overridePath)
      ? ok({ path: overridePath, source: "override" })
      : err(makeError("GRAMMAR_ASSET_NOT_FOUND", `Configured WASM grammar override for '${grammar}' does not exist.`));
  }

  const fileName = GRAMMAR_FILENAMES[grammar];
  const bundledPath = fileURLToPath(new URL(`./wasm/${fileName}`, import.meta.url));
  if (fs.existsSync(bundledPath)) {
    return ok({ path: bundledPath, source: "bundled_dist" });
  }

  try {
    return ok({ path: moduleRequire.resolve(`@vscode/tree-sitter-wasm/wasm/${fileName}`), source: "dev_package" });
  } catch (error: unknown) {
    return err(
      makeError("GRAMMAR_ASSET_NOT_FOUND", `Unable to locate WASM grammar '${fileName}' for '${grammar}': ${errorDetail(error)}`),
    );
  }
}

function createManagedSyntaxTree(
  grammar: TreeSitterGrammarKey,
  sourceText: string,
  parser: Parser,
  tree: Tree,
  onDispose: (managed: ManagedSyntaxTree) => void,
): ManagedSyntaxTree {
  let disposed = false;
  const ensureActive = (): void => {
    if (disposed) throw new Error("ManagedSyntaxTree has already been disposed.");
  };

  const managed: ManagedSyntaxTree = {
    grammar,
    sourceText,
    get rootNode(): SyntaxNode {
      ensureActive();
      return tree.rootNode;
    },
    get hasError(): boolean {
      ensureActive();
      return tree.rootNode.hasError;
    },
    get isDisposed(): boolean {
      return disposed;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      onDispose(managed);
      try {
        tree.delete();
      } finally {
        parser.delete();
      }
    },
  };
  return managed;
}

async function ensureRuntimeInitialized(state: RuntimeState): Promise<Result<void, TreeSitterError>> {
  if (state.disposed) {
    return err(makeError("RUNTIME_DISPOSED", "Tree-sitter runtime has already been disposed."));
  }
  if (state.initPromise !== null) return state.initPromise;

  state.initPromise = (async () => {
    const corePath = resolveCoreWasmPath();
    if (!corePath.ok) {
      state.initPromise = null;
      return corePath;
    }
    try {
      await Parser.init({ locateFile: () => corePath.value });
      return ok(undefined);
    } catch (error: unknown) {
      state.initPromise = null;
      return err(makeError("WASM_INIT_FAILED", `Failed to initialize web-tree-sitter runtime: ${errorDetail(error)}`));
    }
  })();
  return state.initPromise;
}

async function loadGrammarLanguage(
  state: RuntimeState,
  grammar: TreeSitterGrammarKey,
): Promise<Result<Language, TreeSitterError>> {
  if (state.disposed) {
    return err(makeError("RUNTIME_DISPOSED", "Tree-sitter runtime has already been disposed."));
  }
  const cached = state.languageCache.get(grammar);
  if (cached !== undefined) return cached;

  const pending = (async (): Promise<Result<Language, TreeSitterError>> => {
    const initialized = await ensureRuntimeInitialized(state);
    if (!initialized.ok) {
      state.languageCache.delete(grammar);
      return initialized;
    }
    const resolved = resolveGrammarWasm(grammar, state.grammarPathOverrides);
    if (!resolved.ok) {
      state.languageCache.delete(grammar);
      return resolved;
    }
    try {
      const wasmBytes = await fs.promises.readFile(resolved.value.path);
      return ok(await Language.load(wasmBytes));
    } catch (error: unknown) {
      state.languageCache.delete(grammar);
      return err(makeError("GRAMMAR_LOAD_FAILED", `Failed to load Tree-sitter grammar '${grammar}': ${errorDetail(error)}`));
    }
  })();

  state.languageCache.set(grammar, pending);
  return pending;
}

async function parseSourceWithRuntime(
  state: RuntimeState,
  grammar: TreeSitterGrammarKey,
  sourceText: string,
): Promise<Result<ManagedSyntaxTree, TreeSitterError>> {
  if (state.disposed) {
    return err(makeError("RUNTIME_DISPOSED", "Tree-sitter runtime has already been disposed."));
  }
  const languageResult = await loadGrammarLanguage(state, grammar);
  if (!languageResult.ok) return languageResult;
  if (state.disposed) {
    return err(makeError("RUNTIME_DISPOSED", "Tree-sitter runtime was disposed before parse started."));
  }

  const parser = new Parser();
  try {
    parser.setLanguage(languageResult.value);
    const tree = parser.parse(sourceText);
    if (tree === null) {
      parser.delete();
      return err(makeError("PARSE_FAILED", `Tree-sitter returned null syntax tree for '${grammar}'.`));
    }
    const managed = createManagedSyntaxTree(grammar, sourceText, parser, tree, (item) => {
      state.activeTrees.delete(item);
    });
    state.activeTrees.add(managed);
    return ok(managed);
  } catch (error: unknown) {
    parser.delete();
    return err(makeError("PARSE_FAILED", `Tree-sitter failed to parse '${grammar}' source: ${errorDetail(error)}`));
  }
}

function disposeRuntimeState(state: RuntimeState): void {
  if (state.disposed) {
    return;
  }
  state.disposed = true;
  const remaining = [...state.activeTrees];
  state.activeTrees.clear();
  for (const tree of remaining) {
    try {
      tree.dispose();
    } catch {
      // Best-effort cleanup of remaining WASM syntax trees.
    }
  }
  state.languageCache.clear();
  state.initPromise = null;
}

export function createTreeSitterRuntime(options: TreeSitterRuntimeOptions = {}): TreeSitterRuntime {
  const state: RuntimeState = {
    disposed: false,
    initPromise: null,
    languageCache: new Map(),
    activeTrees: new Set(),
    grammarPathOverrides: options.grammarPathOverrides,
  };

  return {
    get isDisposed(): boolean {
      return state.disposed;
    },
    ensureInitialized: () => ensureRuntimeInitialized(state),
    resolveGrammarWasmPath: (grammar) => resolveGrammarWasm(grammar, state.grammarPathOverrides),
    loadLanguage: (grammar) => loadGrammarLanguage(state, grammar),
    parseSource: (grammar, sourceText) => parseSourceWithRuntime(state, grammar, sourceText),
    dispose: () => disposeRuntimeState(state),
  };
}
