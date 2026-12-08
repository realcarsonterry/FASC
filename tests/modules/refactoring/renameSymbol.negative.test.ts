import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyTransformPlan,
  planRenameSymbol,
} from "../../../src/languages/typescript/transforms/planApplier.js";
import { err, ok } from "../../../src/shared/result.js";

const tempDirs: string[] = [];

function createTempWorkspace(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-rename-neg-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  return dir;
}

const BASE_TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    strict: true,
    noEmit: true,
  },
  include: ["src/**/*.ts"],
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("renameSymbol fail-closed rejection matrix", () => {
  it("rejects invalid identifiers, reserved keywords, and no-op same-name renames", () => {
    const workspace = createTempWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/mod.ts": "export function alpha(): number { return 1; }\n",
    });

    for (const invalidName of ["", "   ", "123abc", "bad-name", "class", "return", "await", "unknown", " alpha"]) {
      const res = planRenameSymbol({
        workspaceRoot: workspace,
        symbolId: "sym:v1|src/mod.ts|function|alpha",
        newName: invalidName,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_NEW_NAME");
      }
    }

    const same = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/mod.ts|function|alpha",
      newName: "alpha",
    });
    expect(same.ok).toBe(false);
    if (!same.ok) {
      expect(same.error.code).toBe("SAME_SYMBOL_NAME");
    }
  });

  it("rejects top-level conflicts in declaring file, consumer file, inner scope capture, and outer/global shadowing", () => {
    const workspace = createTempWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/dep.ts": "export const importedConflict = 10;\n",
      "src/mod.ts": [
        'import { importedConflict } from "./dep.js";',
        "export function targetFn(): number { return importedConflict + Math.abs(-1); }",
        "export function existingTopLevel(): number { return 2; }",
        "export function callerWithLocalShadow(): number {",
        "  const innerShadow = 99;",
        "  return innerShadow + targetFn();",
        "}",
        "",
      ].join("\n"),
      "src/consumer.ts": [
        'import { targetFn } from "./mod.js";',
        "const consumerConflict = 5;",
        "export function useTarget(): number { return targetFn() + consumerConflict; }",
        "",
      ].join("\n"),
    });

    const cases = [
      { label: "source top-level collision", newName: "existingTopLevel" },
      { label: "source import collision", newName: "importedConflict" },
      { label: "consumer top-level collision", newName: "consumerConflict" },
      { label: "enclosing local scope capture", newName: "innerShadow" },
      { label: "outer global shadowing", newName: "Math" },
    ] as const;

    for (const testCase of cases) {
      const res = planRenameSymbol({
        workspaceRoot: workspace,
        symbolId: "sym:v1|src/mod.ts|function|targetFn",
        newName: testCase.newName,
      });
      expect(res.ok, testCase.label).toBe(false);
      if (!res.ok) {
        expect(res.error.code, testCase.label).toBe("SYMBOL_NAME_CONFLICT");
      }
    }
  });

  it("blocks renaming a Public API entry export by default, and flags affectsPublicApi when deferred to gate", () => {
    const workspace = createTempWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/index.ts": "export function publicEntryFn(): string { return 'ok'; }\n",
    });

    const blocked = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/index.ts|function|publicEntryFn",
      newName: "renamedPublicEntryFn",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe("PUBLIC_API_RENAME_BLOCKED");
    }

    const deferred = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/index.ts|function|publicEntryFn",
      newName: "renamedPublicEntryFn",
      publicExportPolicy: "defer_to_gate",
    });
    expect(deferred.ok).toBe(true);
    if (deferred.ok) {
      expect(deferred.value.affectsPublicApi).toBe(true);
      expect(deferred.value.publicApiEntryFilesAffected).toEqual(["src/index.ts"]);
    }
  });

  it("rejects dynamic reflection and dynamic namespace access fail-closed", () => {
    const wsNamespaceDynamic = createTempWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/mod.ts": "export function secretOp(): number { return 7; }\n",
      "src/caller.ts": [
        'import * as modNs from "./mod.js";',
        "export function callDynamic(key: keyof typeof modNs): unknown {",
        "  return modNs[key];",
        "}",
        "",
      ].join("\n"),
    });

    const nsRes = planRenameSymbol({
      workspaceRoot: wsNamespaceDynamic,
      symbolId: "sym:v1|src/mod.ts|function|secretOp",
      newName: "renamedOp",
    });
    expect(nsRes.ok).toBe(false);
    if (!nsRes.ok) {
      expect(nsRes.error.code).toBe("UNSAFE_REFERENCE_PATTERN");
    }

    const wsReflect = createTempWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/mod.ts": [
        "export function reflectiveOp(obj: Record<string, unknown>, key: string): unknown {",
        "  return Reflect.get(obj, key);",
        "}",
        "",
      ].join("\n"),
    });

    const reflectRes = planRenameSymbol({
      workspaceRoot: wsReflect,
      symbolId: "sym:v1|src/mod.ts|function|reflectiveOp",
      newName: "renamedReflectiveOp",
    });
    expect(reflectRes.ok).toBe(false);
    if (!reflectRes.ok) {
      expect(reflectRes.error.code).toBe("UNSAFE_REFERENCE_PATTERN");
    }

    const wsEval = createTempWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/mod.ts": [
        "export function evalOp(code: string): unknown {",
        "  return eval(code);",
        "}",
        "",
      ].join("\n"),
    });

    const evalRes = planRenameSymbol({
      workspaceRoot: wsEval,
      symbolId: "sym:v1|src/mod.ts|function|evalOp",
      newName: "renamedEvalOp",
    });
    expect(evalRes.ok).toBe(false);
    if (!evalRes.ok) {
      expect(evalRes.error.code).toBe("POSITION_SENSITIVE_SEMANTICS_BLOCKED");
    }
  });

  it("rejects unsupported declarations, stale fingerprints, write errors, and corrupted post-write syntax", () => {
    const workspace = createTempWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/unsupported.ts": [
        "export default function defFn(): number { return 1; }",
        "export function overloaded(x: string): string;",
        "export function overloaded(x: number): number;",
        "export function overloaded(x: string | number): string | number { return x; }",
        "export const { destructured } = { destructured: 1 };",
        "export interface Merged { a: number; }",
        "export interface Merged { b: string; }",
        "export function safeFn(): number { return 42; }",
        "",
      ].join("\n"),
    });

    const defRes = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/unsupported.ts|function|defFn",
      newName: "renamedDef",
    });
    expect(defRes.ok).toBe(false);
    if (!defRes.ok) {
      expect(defRes.error.code).toBe("UNSUPPORTED_DEFAULT_EXPORT");
    }

    const overloadRes = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/unsupported.ts|function|overloaded|impl",
      newName: "renamedOverloaded",
    });
    expect(overloadRes.ok).toBe(false);
    if (!overloadRes.ok) {
      expect(overloadRes.error.code).toBe("UNSUPPORTED_FUNCTION_OVERLOAD");
    }

    const destructuredRes = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/unsupported.ts|variable|destructured",
      newName: "renamedDestructured",
    });
    expect(destructuredRes.ok).toBe(false);
    if (!destructuredRes.ok) {
      expect(destructuredRes.error.code).toBe("UNSUPPORTED_MULTI_DECLARATOR");
    }

    const mergedRes = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/unsupported.ts|interface|Merged|#1",
      newName: "RenamedMerged",
    });
    expect(mergedRes.ok).toBe(false);
    if (!mergedRes.ok) {
      expect(mergedRes.error.code).toBe("UNSUPPORTED_DECLARATION_MERGING");
    }

    const staleSource = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/unsupported.ts|function|safeFn",
      newName: "safeFnV2",
      expectedSourceFingerprint: "wrong-sha256",
    });
    expect(staleSource.ok).toBe(false);
    if (!staleSource.ok) {
      expect(staleSource.error.code).toBe("STALE_SOURCE_FINGERPRINT");
    }

    const validPlan = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/unsupported.ts|function|safeFn",
      newName: "safeFnV2",
    });
    expect(validPlan.ok).toBe(true);
    if (!validPlan.ok) {
      return;
    }

    const tampered = applyTransformPlan({
      workspaceRoot: workspace,
      plan: { ...validPlan.value, planFingerprint: "tampered" },
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) {
      expect(tampered.error.code).toBe("STALE_PLAN_FINGERPRINT");
    }

    const writeFailed = applyTransformPlan({
      workspaceRoot: workspace,
      plan: validPlan.value,
      fileWriter: {
        writeFile: () => err({ code: "EACCES", message: "Simulated disk error" }),
      },
    });
    expect(writeFailed.ok).toBe(false);
    if (!writeFailed.ok) {
      expect(writeFailed.error.code).toBe("FS_WRITE_FAILED");
    }

    const parseFailed = applyTransformPlan({
      workspaceRoot: workspace,
      plan: validPlan.value,
      fileWriter: {
        writeFile: (wp) => {
          fs.writeFileSync(path.join(workspace, wp), "export function ((( broken", "utf8");
          return ok(undefined);
        },
      },
    });
    expect(parseFailed.ok).toBe(false);
    if (!parseFailed.ok) {
      expect(parseFailed.error.code).toBe("POST_WRITE_PARSE_FAILED");
    }
  });
});
