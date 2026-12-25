import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTypeScriptNativeTransformProvider } from "../../../src/languages/typescript/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  }
});

function createTempTsWorkspace(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-extract-unit-"));
  tempDirs.push(dir);
  const allFiles: Record<string, string> = {
    "package.json": JSON.stringify({ name: "extract-unit", type: "module" }, null, 2),
    "tsconfig.json": JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    ...files,
  };
  for (const [rel, content] of Object.entries(allFiles)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

describe("TypeScript restricted extractFunction (unit matrix)", () => {
  const provider = createTypeScriptNativeTransformProvider();

  it("extracts a single assigned variable slice with exact inferred types and zero writes during planning", async () => {
    const source = [
      "export interface OrderInput {",
      "  readonly subtotal: number;",
      "  readonly tier: 'bronze' | 'silver' | 'gold' | 'vip';",
      "  readonly isHoliday: boolean;",
      "}",
      "",
      "export function calculateOrderTotal(order: OrderInput): number {",
      "  let discount = 0;",
      "  if (order.tier === 'vip') {",
      "    discount += order.subtotal * 0.2;",
      "  } else if (order.tier === 'gold') {",
      "    discount += order.subtotal * 0.1;",
      "  }",
      "  if (order.isHoliday) {",
      "    discount += 15;",
      "  }",
      "  return Math.max(0, order.subtotal - discount);",
      "}",
      "",
    ].join("\n");
    const ws = createTempTsWorkspace({ "src/pricing.ts": source });
    const fileAbs = path.join(ws, "src/pricing.ts");
    const beforeFp = computeContentFingerprint(source);

    const planned = await provider.planExtractFunction!({
      workspaceRoot: ws,
      symbolId: "sym:v1|src/pricing.ts|function|calculateOrderTotal",
      newFunctionName: "computeDiscount",
      startLine: 9,
      endLine: 16,
    });
    expect(planned.ok, JSON.stringify(planned)).toBe(true);
    if (!planned.ok) return;

    // Planning must never modify disk
    expect(computeContentFingerprint(fs.readFileSync(fileAbs, "utf8"))).toBe(beforeFp);
    expect(planned.value.parameters).toEqual([
      { name: "order", typeText: "OrderInput" },
      { name: "discount", typeText: "number" },
    ]);
    expect(planned.value.returnSpec).toEqual({
      kind: "single_assigned_var",
      variableName: "discount",
      declarationKind: "existing",
      returnTypeText: "number",
    });
    expect(planned.value.extractedSymbolId).toBe("sym:v1|src/pricing.ts|function|computeDiscount");

    const applied = await provider.applyTransformPlan({
      workspaceRoot: ws,
      plan: planned.value,
    });
    expect(applied.ok, JSON.stringify(applied)).toBe(true);
    if (!applied.ok) return;
    expect(applied.value.operation).toBe("extractFunction");
    expect(applied.value.syntaxVerified).toBe(true);

    const updated = fs.readFileSync(fileAbs, "utf8");
    expect(updated).toContain("  discount = computeDiscount(order, discount);");
    expect(updated).toContain(
      "function computeDiscount(order: OrderInput, discount: number): number {",
    );
    expect(updated).toContain("  return discount;");
  });

  it("extracts tail single_return, void, locally-declared single output, class method without this, and arrow function", async () => {
    const source = [
      "export function classify(score: number): 'high' | 'mid' | 'low' {",
      "  const clamped = Math.max(0, Math.min(100, score));",
      "  if (clamped >= 80) {",
      "    return 'high';",
      "  } else if (clamped >= 50) {",
      "    return 'mid';",
      "  } else {",
      "    return 'low';",
      "  }",
      "}",
      "",
      "export function recordTags(items: string[], level: number): void {",
      "  if (level > 1) {",
      "    items.push('elevated');",
      "  }",
      "  if (level > 5) {",
      "    items.push('critical');",
      "  }",
      "}",
      "",
      "export const computeScore = (base: number, bonus: boolean): number => {",
      "  let adjusted = base;",
      "  if (bonus) {",
      "    adjusted += 10;",
      "  }",
      "  return adjusted * 2;",
      "};",
      "",
      "export class Formatter {",
      "  format(value: number, loud: boolean): string {",
      "    let label = String(value);",
      "    if (loud) {",
      "      label = label.toUpperCase() + '!';",
      "    }",
      "    return label;",
      "  }",
      "}",
      "",
    ].join("\n");
    const ws = createTempTsWorkspace({ "src/cases.ts": source });

    // 1) single_return tail
    const retPlan = await provider.planExtractFunction!({
      workspaceRoot: ws,
      symbolId: "sym:v1|src/cases.ts|function|classify",
      newFunctionName: "classifyClamped",
      startLine: 3,
      endLine: 9,
    });
    expect(retPlan.ok, JSON.stringify(retPlan)).toBe(true);
    if (retPlan.ok) {
      expect(retPlan.value.returnSpec.kind).toBe("single_return");
      expect(retPlan.value.parameters).toEqual([{ name: "clamped", typeText: "number" }]);
    }

    // 2) void extraction
    const voidPlan = await provider.planExtractFunction!({
      workspaceRoot: ws,
      symbolId: "sym:v1|src/cases.ts|function|recordTags",
      newFunctionName: "appendLevelTags",
      startLine: 13,
      endLine: 18,
    });
    expect(voidPlan.ok, JSON.stringify(voidPlan)).toBe(true);
    if (voidPlan.ok) {
      expect(voidPlan.value.returnSpec).toEqual({ kind: "void", returnTypeText: "void" });
    }

    // 3) const arrow function + locally declared single output
    const localOutPlan = await provider.planExtractFunction!({
      workspaceRoot: ws,
      symbolId: "sym:v1|src/cases.ts|variable|computeScore",
      newFunctionName: "computeAdjusted",
      startLine: 22,
      endLine: 25,
    });
    expect(localOutPlan.ok, JSON.stringify(localOutPlan)).toBe(true);
    if (localOutPlan.ok) {
      expect(localOutPlan.value.returnSpec).toEqual({
        kind: "single_assigned_var",
        variableName: "adjusted",
        declarationKind: "const",
        returnTypeText: "number",
      });
    }

    // 4) class method without `this`
    const methodPlan = await provider.planExtractFunction!({
      workspaceRoot: ws,
      symbolId: "sym:v1|src/cases.ts|class|Formatter",
      methodName: "format",
      newFunctionName: "decorateLabel",
      startLine: 32,
      endLine: 34,
    });
    expect(methodPlan.ok, JSON.stringify(methodPlan)).toBe(true);
    if (methodPlan.ok) {
      expect(methodPlan.value.methodName).toBe("format");
      const applied = await provider.applyTransformPlan({ workspaceRoot: ws, plan: methodPlan.value });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      const updated = fs.readFileSync(path.join(ws, "src/cases.ts"), "utf8");
      expect(updated).toContain("label = decorateLabel(loud, label);");
      expect(updated).toContain("function decorateLabel(loud: boolean, label: string): string {");
    }
  });

  it("preserves UTF-8 BOM, CRLF, single quotes, no-semicolon style, 4-space indentation, and owned comments", async () => {
    const source = [
      "\uFEFFexport function formatMessage(name: string, excited: boolean): string {",
      "    let out = 'hello ' + name",
      "",
      "    // Apply punctuation rules",
      "    if (excited) {",
      "        // Internal exclamation note",
      "        out = out + '!'",
      "    } // end excited",
      "    return out",
      "}",
      "",
    ].join("\r\n");
    const ws = createTempTsWorkspace({ "src/style.ts": source });
    const fileAbs = path.join(ws, "src/style.ts");

    const planned = await provider.planExtractFunction!({
      workspaceRoot: ws,
      symbolId: "sym:v1|src/style.ts|function|formatMessage",
      newFunctionName: "applyPunctuation",
      startLine: 5,
      endLine: 8,
    });
    expect(planned.ok, JSON.stringify(planned)).toBe(true);
    if (!planned.ok) return;

    const applied = await provider.applyTransformPlan({ workspaceRoot: ws, plan: planned.value });
    expect(applied.ok, JSON.stringify(applied)).toBe(true);

    const updated = fs.readFileSync(fileAbs, "utf8");
    expect(updated.startsWith("\uFEFF")).toBe(true);
    expect(updated).toContain("\r\n");
    expect(updated.replace(/\r\n/g, "")).not.toContain("\n");
    expect(updated).toContain("    out = applyPunctuation(excited, out)\r\n");
    expect(updated).toContain("function applyPunctuation(excited: boolean, out: string): string {\r\n");
    expect(updated).toContain("    // Apply punctuation rules\r\n");
    expect(updated).toContain("        // Internal exclamation note\r\n");
    expect(updated).toContain("    } // end excited\r\n");
    expect(updated).toContain("    return out\r\n");
    expect(updated).not.toContain("return out;");
  });

  it("allows internal break/continue inside a loop wholly contained in the selection", async () => {
    const source = [
      "export function findFirstEven(nums: readonly number[]): number {",
      "  let found = -1;",
      "  for (const n of nums) {",
      "    if (n < 0) continue;",
      "    if (n % 2 === 0) {",
      "      found = n;",
      "      break;",
      "    }",
      "  }",
      "  return found;",
      "}",
      "",
    ].join("\n");
    const ws = createTempTsWorkspace({ "src/loop.ts": source });
    const planned = await provider.planExtractFunction!({
      workspaceRoot: ws,
      symbolId: "sym:v1|src/loop.ts|function|findFirstEven",
      newFunctionName: "scanEven",
      startLine: 3,
      endLine: 9,
    });
    expect(planned.ok, JSON.stringify(planned)).toBe(true);
  });

  it("fails closed with zero writes on every unsafe control-flow, closure, binding, async/gen, range, type, and scope anti-case", async () => {
    const source = [
      "let moduleCounter = 0;",
      "export function earlyReturnCase(x: number): number {",
      "  let acc = x;",
      "  if (acc < 0) {",
      "    return -1;",
      "  }",
      "  acc += 10;",
      "  return acc;",
      "}",
      "",
      "export function multiWriteCase(x: number): number {",
      "  let a = 1;",
      "  let b = 2;",
      "  if (x > 0) {",
      "    a += x;",
      "    b += x * 2;",
      "  }",
      "  return a + b;",
      "}",
      "",
      "export function moduleMutationCase(x: number): number {",
      "  if (x > 0) {",
      "    moduleCounter += x;",
      "  }",
      "  return x;",
      "}",
      "",
      "export function nestedClosureMutationCase(x: number): () => void {",
      "  let total = 0;",
      "  const bump = (): void => {",
      "    total += x;",
      "  };",
      "  bump();",
      "  return () => { void total; };",
      "}",
      "",
      "export class Base {",
      "  tag(): string { return 'base'; }",
      "}",
      "",
      "export class Sub extends Base {",
      "  private factor = 2;",
      "  useThis(v: number): number {",
      "    const scaled = v * this.factor;",
      "    return scaled;",
      "  }",
      "  useSuper(v: number): string {",
      "    const prefix = super.tag();",
      "    return prefix + String(v);",
      "  }",
      "}",
      "",
      "export function useArguments(a: number): number {",
      "  const count = arguments.length;",
      "  return a + count;",
      "}",
      "",
      "export function* genCase(n: number): Generator<number> {",
      "  if (n > 0) {",
      "    yield n;",
      "  }",
      "}",
      "",
      "export async function asyncCase(p: Promise<number>): Promise<number> {",
      "  const v = await p;",
      "  return v + 1;",
      "}",
      "",
      "export function anyInputCase(x: any): number {",
      "  const n = Number(x);",
      "  return n + 1;",
      "}",
      "",
      "export function conflictCase(x: number): number {",
      "  const existingLocal = x + 1;",
      "  const doubled = existingLocal * 2;",
      "  return doubled;",
      "}",
      "",
      "export function ambiguousCommentCase(x: number): number {",
      "  let out = x;",
      "  // Ambiguous comment without blank line",
      "  if (x > 0) {",
      "    out += 1;",
      "  }",
      "  return out;",
      "}",
      "",
      "export function crossBlockJumpCase(nums: readonly number[]): number {",
      "  let sum = 0;",
      "  for (const n of nums) {",
      "    if (n < 0) break;",
      "    sum += n;",
      "  }",
      "  return sum;",
      "}",
      "",
    ].join("\n");
    const ws = createTempTsWorkspace({
      "src/unsafe.ts": source,
      "src/labelJump.ts": [
        "export function withBareContinue(flag: boolean): void {",
        "  if (flag) {",
        "    continue;",
        "  }",
        "}",
        "export function withLabeledBreak(flag: boolean): void {",
        "  if (flag) {",
        "    break outer;",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    const unsafeAbs = path.join(ws, "src/unsafe.ts");
    const beforeUnsafeFp = computeContentFingerprint(source);

    const cases: readonly {
      readonly label: string;
      readonly input: Parameters<NonNullable<typeof provider.planExtractFunction>>[0];
      readonly expectedCode: string;
    }[] = [
      {
        label: "mixed early return + fall-through",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|earlyReturnCase", newFunctionName: "h1", startLine: 4, endLine: 6 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "multiple live outputs (>1 written local read after)",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|multiWriteCase", newFunctionName: "h2", startLine: 14, endLine: 17 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "module state mutation",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|moduleMutationCase", newFunctionName: "h3", startLine: 22, endLine: 24 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "nested closure mutating outer local",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|nestedClosureMutationCase", newFunctionName: "h4", startLine: 30, endLine: 33 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "this reference in class method",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|class|Sub", methodName: "useThis", newFunctionName: "h5", startLine: 44, endLine: 45 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "super reference in class method",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|class|Sub", methodName: "useSuper", newFunctionName: "h6", startLine: 48, endLine: 49 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "arguments binding",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|useArguments", newFunctionName: "h7", startLine: 54, endLine: 55 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "yield inside generator",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|genCase", newFunctionName: "h8", startLine: 59, endLine: 61 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "await inside async function",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|asyncCase", newFunctionName: "h9", startLine: 65, endLine: 66 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "any parameter refuses to degrade to any",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|anyInputCase", newFunctionName: "h10", startLine: 70, endLine: 71 },
        expectedCode: "EXTRACT_TYPE_INFERENCE_FAILED",
      },
      {
        label: "name collision with enclosing local variable",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|conflictCase", newFunctionName: "existingLocal", startLine: 76, endLine: 77 },
        expectedCode: "SYMBOL_NAME_CONFLICT",
      },
      {
        label: "name collision with top-level function",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|conflictCase", newFunctionName: "earlyReturnCase", startLine: 76, endLine: 77 },
        expectedCode: "SYMBOL_NAME_CONFLICT",
      },
      {
        label: "invalid reserved identifier name",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|conflictCase", newFunctionName: "return", startLine: 76, endLine: 77 },
        expectedCode: "INVALID_NEW_NAME",
      },
      {
        label: "ambiguous comment ownership",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|ambiguousCommentCase", newFunctionName: "h11", startLine: 83, endLine: 85 },
        expectedCode: "COMMENT_OWNERSHIP_UNCLEAR",
      },
      {
        label: "nested loop body slice partially splits statement",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|crossBlockJumpCase", newFunctionName: "h12", startLine: 92, endLine: 93 },
        expectedCode: "INVALID_EXTRACT_RANGE",
      },
      {
        label: "cross-block continue outside loop",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/labelJump.ts|function|withBareContinue", newFunctionName: "h13", startLine: 2, endLine: 4 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "cross-block labeled break targeting outside selection",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/labelJump.ts|function|withLabeledBreak", newFunctionName: "h14", startLine: 7, endLine: 9 },
        expectedCode: "UNSAFE_CONTROL_FLOW",
      },
      {
        label: "reversed line range",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/unsafe.ts|function|conflictCase", newFunctionName: "h15", startLine: 77, endLine: 75 },
        expectedCode: "INVALID_EXTRACT_RANGE",
      },
    ];

    for (const c of cases) {
      const res = await provider.planExtractFunction!(c.input);
      expect(res.ok, `${c.label}: expected fail-closed ${c.expectedCode}, got ${JSON.stringify(res)}`).toBe(false);
      if (!res.ok) {
        expect(res.error.code, `${c.label}: ${res.error.message}`).toBe(c.expectedCode);
      }
    }

    // Zero disk writes across all rejected cases
    expect(computeContentFingerprint(fs.readFileSync(unsafeAbs, "utf8"))).toBe(beforeUnsafeFp);
  });

  it("rejects decorated classes/methods, overloaded methods, and dynamic this[key]/Reflect/Proxy/Object.defineProperty usage fail-closed", async () => {
    const classUnsafeSource = [
      "function Sealed(_target: unknown): void {}",
      "function Tracked(_target: unknown, _key: string, _desc: PropertyDescriptor): void {}",
      "function Checked(_target: unknown, _key: string, _idx: number): void {}",
      "",
      "@Sealed",
      "export class DecoratedClass {",
      "  compute(x: number): number {",
      "    const y = x + 1;",
      "    return y;",
      "  }",
      "}",
      "",
      "export class GuardedClass {",
      "  @Tracked",
      "  decoratedMethod(x: number): number {",
      "    const y = x * 2;",
      "    return y;",
      "  }",
      "",
      "  decoratedParam(@Checked x: number): number {",
      "    const y = x * 3;",
      "    return y;",
      "  }",
      "",
      "  overloaded(x: number): number;",
      "  overloaded(x: string): string;",
      "  overloaded(x: number | string): number | string {",
      "    return x;",
      "  }",
      "",
      "  dynamicThis(key: string): unknown {",
      "    const val = (this as unknown as Record<string, unknown>)[key];",
      "    return val;",
      "  }",
      "",
      "  rawDynamicThis(key: 'tag'): string {",
      "    const val = this[key];",
      "    return val;",
      "  }",
      "  readonly tag = 'ok';",
      "",
      "  useReflect(obj: Record<string, number>, k: string): unknown {",
      "    const out = Reflect.get(obj, k);",
      "    return out;",
      "  }",
      "",
      "  useProxy(obj: Record<string, number>): Record<string, number> {",
      "    const wrapped = new Proxy(obj, {});",
      "    return wrapped;",
      "  }",
      "",
      "  useDefineProp(obj: Record<string, number>): Record<string, number> {",
      "    Object.defineProperty(obj, 'x', { value: 1 });",
      "    return obj;",
      "  }",
      "}",
      "",
    ].join("\n");

    const ws = createTempTsWorkspace({ "src/classUnsafe.ts": classUnsafeSource });
    const fileAbs = path.join(ws, "src/classUnsafe.ts");
    const beforeFp = computeContentFingerprint(classUnsafeSource);

    const cases: readonly {
      readonly label: string;
      readonly input: Parameters<NonNullable<typeof provider.planExtractFunction>>[0];
      readonly expectedCode: string;
    }[] = [
      {
        label: "decorated class",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/classUnsafe.ts|class|DecoratedClass", methodName: "compute", newFunctionName: "dc1", startLine: 8, endLine: 9 },
        expectedCode: "UNSUPPORTED_DECORATOR",
      },
      {
        label: "decorated method",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/classUnsafe.ts|class|GuardedClass", methodName: "decoratedMethod", newFunctionName: "dc2", startLine: 16, endLine: 17 },
        expectedCode: "UNSUPPORTED_DECORATOR",
      },
      {
        label: "decorated method parameter",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/classUnsafe.ts|class|GuardedClass", methodName: "decoratedParam", newFunctionName: "dc3", startLine: 21, endLine: 22 },
        expectedCode: "UNSUPPORTED_DECORATOR",
      },
      {
        label: "overloaded method",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/classUnsafe.ts|class|GuardedClass", methodName: "overloaded", newFunctionName: "dc4", startLine: 28, endLine: 28 },
        expectedCode: "UNSUPPORTED_FUNCTION_OVERLOAD",
      },
      {
        label: "dynamic this[key] access",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/classUnsafe.ts|class|GuardedClass", methodName: "rawDynamicThis", newFunctionName: "dc5", startLine: 37, endLine: 38 },
        expectedCode: "UNSAFE_DYNAMIC_USAGE",
      },
      {
        label: "Reflect.get dynamic reflection",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/classUnsafe.ts|class|GuardedClass", methodName: "useReflect", newFunctionName: "dc6", startLine: 43, endLine: 44 },
        expectedCode: "UNSAFE_DYNAMIC_USAGE",
      },
      {
        label: "new Proxy dynamic construction",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/classUnsafe.ts|class|GuardedClass", methodName: "useProxy", newFunctionName: "dc7", startLine: 48, endLine: 49 },
        expectedCode: "UNSAFE_DYNAMIC_USAGE",
      },
      {
        label: "Object.defineProperty mutation",
        input: { workspaceRoot: ws, symbolId: "sym:v1|src/classUnsafe.ts|class|GuardedClass", methodName: "useDefineProp", newFunctionName: "dc8", startLine: 53, endLine: 54 },
        expectedCode: "UNSAFE_DYNAMIC_USAGE",
      },
    ];

    for (const c of cases) {
      const res = await provider.planExtractFunction!(c.input);
      expect(res.ok, `${c.label}: expected ${c.expectedCode}, got ${JSON.stringify(res)}`).toBe(false);
      if (!res.ok) {
        expect(res.error.code, `${c.label}: ${res.error.message}`).toBe(c.expectedCode);
      }
    }

    expect(computeContentFingerprint(fs.readFileSync(fileAbs, "utf8"))).toBe(beforeFp);
  });
});
