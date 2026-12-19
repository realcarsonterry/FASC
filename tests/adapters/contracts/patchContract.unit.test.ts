import { describe, expect, it } from "vitest";
import {
  PATCH_EXECUTION_MODES,
  PATCH_INTENTS,
  PATCH_OPERATION_KINDS,
  formatPatchContractHelp,
  formatPatchInputIssues,
  getPatchContractExample,
  getPatchContractSchemaDocument,
  parsePatchOperations,
  toJsonPointer,
} from "../../../src/adapters/contracts/public.js";
import type { PatchInputIssue } from "../../../src/adapters/contracts/public.js";

/* ------------------------------------------------------------------ */
/* Minimal JSON Schema validator (subset emitted by z.toJSONSchema)     */
/* ------------------------------------------------------------------ */

const SUPPORTED_KEYWORDS = new Set([
  "$schema",
  "title",
  "description",
  "type",
  "const",
  "enum",
  "oneOf",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "minItems",
  "minLength",
  "pattern",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function collectSchemaKeywords(node: unknown, out: Set<string>): void {
  const record = asRecord(node);
  if (record === null) {
    return;
  }
  for (const [key, value] of Object.entries(record)) {
    out.add(key);
    if (key === "properties") {
      const properties = asRecord(value);
      if (properties !== null) {
        for (const propertyNode of Object.values(properties)) {
          collectSchemaKeywords(propertyNode, out);
        }
      }
      continue;
    }
    if (key === "oneOf" || key === "items") {
      if (Array.isArray(value)) {
        for (const item of value) {
          collectSchemaKeywords(item, out);
        }
      } else {
        collectSchemaKeywords(value, out);
      }
    }
  }
}

function matchesStringSchema(node: Record<string, unknown>, value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const minLength = node["minLength"];
  if (typeof minLength === "number" && value.length < minLength) {
    return false;
  }
  const pattern = node["pattern"];
  return typeof pattern !== "string" || new RegExp(pattern).test(value);
}

function matchesArraySchema(node: Record<string, unknown>, value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false;
  }
  const minItems = node["minItems"];
  if (typeof minItems === "number" && value.length < minItems) {
    return false;
  }
  const items = asRecord(node["items"]);
  return items === null || value.every((item) => matchesSchema(items, item));
}

function hasAllRequiredKeys(
  required: readonly unknown[],
  record: Record<string, unknown>,
): boolean {
  for (const name of required) {
    if (typeof name === "string" && !(name in record)) {
      return false;
    }
  }
  return true;
}

function matchesObjectSchema(node: Record<string, unknown>, value: unknown): boolean {
  const record = asRecord(value);
  if (record === null) {
    return false;
  }
  const properties = asRecord(node["properties"]) ?? {};
  const required = Array.isArray(node["required"]) ? node["required"] : [];
  if (!hasAllRequiredKeys(required, record)) {
    return false;
  }
  if (node["additionalProperties"] === false) {
    for (const key of Object.keys(record)) {
      if (!(key in properties)) {
        return false;
      }
    }
  }
  for (const [key, propertyValue] of Object.entries(record)) {
    const propertyNode = asRecord(properties[key]);
    if (propertyNode !== null && !matchesSchema(propertyNode, propertyValue)) {
      return false;
    }
  }
  return true;
}

function matchesExactlyOneOf(oneOf: readonly unknown[], value: unknown): boolean {
  let matches = 0;
  for (const branch of oneOf) {
    const branchNode = asRecord(branch);
    if (branchNode !== null && matchesSchema(branchNode, value)) {
      matches += 1;
    }
  }
  return matches === 1;
}

function matchesSchema(node: Record<string, unknown>, value: unknown): boolean {
  if ("const" in node) {
    return JSON.stringify(node["const"]) === JSON.stringify(value);
  }
  const enumValues = node["enum"];
  if (Array.isArray(enumValues)) {
    return enumValues.some((item) => JSON.stringify(item) === JSON.stringify(value));
  }
  const oneOf = node["oneOf"];
  if (Array.isArray(oneOf)) {
    return matchesExactlyOneOf(oneOf, value);
  }

  switch (node["type"]) {
    case "string":
      return matchesStringSchema(node, value);
    case "array":
      return matchesArraySchema(node, value);
    case "object":
      return matchesObjectSchema(node, value);
    default:
      return false;
  }
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                             */
/* ------------------------------------------------------------------ */

const VALID_CREATE = { kind: "create", path: "src/b.ts", content: "export const b = 2;\n" };
const VALID_REPLACE = {
  kind: "replace_full",
  path: "src/a.ts",
  expectedBeforeFingerprint: "a".repeat(64),
  content: "export const a = 2;\n",
};
const VALID_HUNKS = {
  kind: "edit_hunks",
  path: "src/a.ts",
  expectedBeforeFingerprint: "a".repeat(64),
  hunks: [{ oldText: "export const a = 1;", newText: "export const a = 2;" }],
};
const VALID_DELETE = {
  kind: "delete",
  path: "src/a.ts",
  expectedBeforeFingerprint: "a".repeat(64),
};

const CROSS_VALIDATION_PROBES: readonly unknown[] = [
  [VALID_CREATE],
  [VALID_REPLACE],
  [VALID_HUNKS],
  [VALID_DELETE],
  [VALID_CREATE, VALID_REPLACE],
  [],
  [{ kind: "replace_full", path: "src/a.ts" }],
  [{ kind: "create", path: "src/a.ts" }],
  [{ kind: "edit_hunks", path: "src/a.ts", expectedBeforeFingerprint: "a".repeat(64) }],
  [{ kind: "delete", path: "src/a.ts" }],
  [{ kind: "create", path: "src/a.ts", content: "x", bogus: 1 }],
  [{ kind: "create", path: "src/a.ts", content: "x", expectedBeforeFingerprint: "z" }],
  [{ kind: "create", path: "", content: "x" }],
  [{ kind: "create", path: "   ", content: "x" }],
  [{ kind: "unknown_kind", path: "src/a.ts" }],
  [{ kind: "create", path: 42, content: "x" }],
  [{ kind: "create", path: "src/a.ts", content: 42 }],
  [{ kind: "edit_hunks", path: "a", expectedBeforeFingerprint: "b", hunks: [] }],
  [{ kind: "edit_hunks", path: "a", expectedBeforeFingerprint: "b", hunks: [{ oldText: "x" }] }],
  [{ kind: "create", path: "src/a.ts", content: "x" }, "not-an-object"],
  null,
  "string",
  42,
  {},
];

function pointersOf(issues: readonly PatchInputIssue[]): readonly string[] {
  return issues.map((issue) => issue.pointer);
}

/* ------------------------------------------------------------------ */
/* Suite                                                                */
/* ------------------------------------------------------------------ */

describe("shared patch entry contract (adapters/contracts)", () => {
  it("reports exact JSON Pointers for every missing required field", () => {
    const result = parsePatchOperations([{ kind: "replace_full", path: "src/a.ts" }], "/operations");
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect([...pointersOf(result.error)].sort()).toEqual([
      "/operations/0/content",
      "/operations/0/expectedBeforeFingerprint",
    ]);
    for (const issue of result.error) {
      expect(issue.code).toBe("INVALID_TYPE");
    }
  });

  it("keeps array short-form pointers relative to the original input document", () => {
    const result = parsePatchOperations([{ kind: "replace_full", path: "src/a.ts" }], "");
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect([...pointersOf(result.error)].sort()).toEqual(["/0/content", "/0/expectedBeforeFingerprint"]);
  });

  it("rejects unknown fields with a per-field pointer", () => {
    const result = parsePatchOperations(
      [{ kind: "create", path: "src/a.ts", content: "x", bogus: 1, extra: 2 }],
      "/operations",
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect([...pointersOf(result.error)].sort()).toEqual([
      "/operations/0/bogus",
      "/operations/0/extra",
    ]);
    expect(result.error.every((issue) => issue.code === "UNEXPECTED_FIELD")).toBe(true);
  });

  it("rejects fields that belong to another union branch", () => {
    const result = parsePatchOperations(
      [{ kind: "create", path: "src/a.ts", content: "x", expectedBeforeFingerprint: "z" }],
      "/operations",
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(pointersOf(result.error)).toEqual(["/operations/0/expectedBeforeFingerprint"]);
  });

  it("rejects an empty operations array at the array pointer", () => {
    const result = parsePatchOperations([], "/operations");
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(pointersOf(result.error)).toEqual(["/operations"]);
    expect(result.error[0]?.code).toBe("VALUE_TOO_SMALL");
  });

  it("rejects an unknown operation kind at the discriminator pointer", () => {
    const result = parsePatchOperations([{ kind: "nope", path: "src/a.ts" }], "/operations");
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(pointersOf(result.error)).toEqual(["/operations/0/kind"]);
    expect(result.error[0]?.code).toBe("UNKNOWN_OPERATION_KIND");
  });

  it("rejects empty hunks and hunk entries with precise pointers", () => {
    const emptyHunks = parsePatchOperations(
      [{ kind: "edit_hunks", path: "a", expectedBeforeFingerprint: "b", hunks: [] }],
      "/operations",
    );
    expect(emptyHunks.ok).toBe(false);
    if (!emptyHunks.ok) {
      expect(pointersOf(emptyHunks.error)).toEqual(["/operations/0/hunks"]);
    }

    const badHunk = parsePatchOperations(
      [{ kind: "edit_hunks", path: "a", expectedBeforeFingerprint: "b", hunks: [{ oldText: "x" }] }],
      "/operations",
    );
    expect(badHunk.ok).toBe(false);
    if (!badHunk.ok) {
      expect(pointersOf(badHunk.error)).toEqual(["/operations/0/hunks/0/newText"]);
    }
  });

  it("trims path and fingerprint but keeps content byte-exact", () => {
    const result = parsePatchOperations(
      [{ kind: "create", path: "  src/a.ts  ", content: "  spaced  \n" }],
      "",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value[0]).toEqual({
      kind: "create",
      path: "src/a.ts",
      content: "  spaced  \n",
    });
  });

  it("escapes JSON Pointer segments per RFC 6901", () => {
    expect(toJsonPointer("/operations", [0, "a/b", "c~d"])).toBe("/operations/0/a~1b/c~0d");
    expect(toJsonPointer("", [])).toBe("");
  });

  it("formats issues with a stable single-line rendering", () => {
    expect(
      formatPatchInputIssues([
        { pointer: "/operations/0/content", code: "INVALID_TYPE", message: "missing" },
        { pointer: "", code: "VALUE_TOO_SMALL", message: "empty" },
      ]),
    ).toBe("/operations/0/content: missing; <root>: empty");
  });

  it("exports a JSON Schema that never loses the union branch conditions", () => {
    const document = getPatchContractSchemaDocument();
    const operations = document.operations;
    const items = asRecord(operations["items"]);
    expect(items).not.toBeNull();
    const oneOf = items?.["oneOf"];
    expect(Array.isArray(oneOf)).toBe(true);
    expect((oneOf as unknown[]).length).toBe(PATCH_OPERATION_KINDS.length);

    const kinds: string[] = [];
    for (const rawBranch of oneOf as unknown[]) {
      const branch = asRecord(rawBranch);
      expect(branch).not.toBeNull();
      expect(branch?.["additionalProperties"]).toBe(false);
      const properties = asRecord(branch?.["properties"]);
      const kindNode = asRecord(properties?.["kind"]);
      kinds.push(String(kindNode?.["const"]));
      const required = branch?.["required"];
      expect(Array.isArray(required)).toBe(true);
      expect((required as unknown[]).includes("kind")).toBe(true);
    }
    expect(kinds.sort()).toEqual([...PATCH_OPERATION_KINDS].sort());
  });

  it("cross-validates the exported JSON Schema against the real parser", () => {
    const document = getPatchContractSchemaDocument();
    const operationsNode = document.operations;

    const keywords = new Set<string>();
    collectSchemaKeywords(operationsNode, keywords);
    const unsupported = [...keywords].filter((keyword) => !SUPPORTED_KEYWORDS.has(keyword));
    expect(unsupported, `validator cannot honestly cover keywords: ${unsupported.join(", ")}`).toEqual(
      [],
    );

    for (const probe of CROSS_VALIDATION_PROBES) {
      const parsed = parsePatchOperations(probe, "");
      const schemaAccepts = matchesSchema(operationsNode, probe);
      expect(
        schemaAccepts,
        `exported schema and real parser disagree on ${JSON.stringify(probe)}`,
      ).toBe(parsed.ok);
    }
  });

  it("derives an example that the real parser accepts and that covers every branch", () => {
    const example = getPatchContractExample();
    expect(example.mode).toBe("refactor");
    expect(example.intent).toBe("general_refactor");
    const parsed = parsePatchOperations(example.operations, "/operations");
    expect(parsed.ok, parsed.ok ? "" : formatPatchInputIssues(parsed.error)).toBe(true);

    const kinds = example.operations.map((operation) => String(operation["kind"])).sort();
    expect(kinds).toEqual([...PATCH_OPERATION_KINDS].sort());

    const paths = example.operations.map((operation) => String(operation["path"]));
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("derives help text from the same rule as the schema and example", () => {
    const help = formatPatchContractHelp();
    for (const kind of PATCH_OPERATION_KINDS) {
      expect(help).toContain(`${kind}:`);
    }
    for (const mode of PATCH_EXECUTION_MODES) {
      expect(help).toContain(mode);
    }
    for (const intent of PATCH_INTENTS) {
      expect(help).toContain(intent);
    }
    expect(help).toContain("fasc patch fingerprint");
  });

  it("keeps the shared enumerations aligned with the frozen v2.2 domain unions", () => {
    expect([...PATCH_EXECUTION_MODES]).toEqual(["refactor", "lock_behavior"]);
    expect([...PATCH_INTENTS]).toEqual([
      "extract_function",
      "split_module",
      "decouple_class",
      "decouple_state",
      "break_cycle",
      "add_characterization_tests",
      "general_refactor",
    ]);
  });
});
