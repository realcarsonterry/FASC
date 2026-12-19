import { z } from "zod";
import {
  PATCH_EXECUTION_MODES,
  PATCH_INTENTS,
  patchOperationsSchema,
  patchPolicySchema,
} from "./patchOperations.js";

/**
 * Every discoverable rendering of the patch contract (exported JSON Schema, ready-to-edit
 * example and human-readable help) is derived from the SAME schema objects that the real
 * parser uses. Nothing here may restate an operation shape by hand.
 */

export interface PatchContractSchemaDocument {
  readonly schemaVersion: "1.0";
  readonly contract: "fasc.patch";
  readonly title: string;
  readonly description: string;
  readonly operations: Record<string, unknown>;
  readonly mode: Record<string, unknown>;
  readonly intent: Record<string, unknown>;
  readonly policy: Record<string, unknown>;
}

export interface PatchContractExampleDocument {
  readonly mode: string;
  readonly intent: string;
  readonly operations: readonly Record<string, unknown>[];
}

interface ContractBranch {
  readonly kind: string;
  readonly required: readonly string[];
  readonly properties: Record<string, unknown>;
}

const EXAMPLE_MODE = "refactor" satisfies (typeof PATCH_EXECUTION_MODES)[number];
const EXAMPLE_INTENT = "general_refactor" satisfies (typeof PATCH_INTENTS)[number];

const PATCH_FIELD_SAMPLES: Readonly<Record<string, unknown>> = {
  content: "export const example = 1;\n",
  expectedBeforeFingerprint: "0".repeat(64),
  hunks: [{ oldText: "export const example = 0;", newText: "export const example = 1;" }],
};

function toJsonSchemaNode(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readBranches(operationsNode: Record<string, unknown>): readonly ContractBranch[] {
  const items = readRecord(operationsNode["items"]);
  const oneOf = items === null ? undefined : items["oneOf"];
  if (!Array.isArray(oneOf)) {
    return [];
  }
  const branches: ContractBranch[] = [];
  for (const rawBranch of oneOf) {
    const branch = readRecord(rawBranch);
    if (branch === null) {
      continue;
    }
    const properties = readRecord(branch["properties"]) ?? {};
    const kindNode = readRecord(properties["kind"]);
    const requiredRaw = branch["required"];
    const required = Array.isArray(requiredRaw)
      ? requiredRaw.filter((name): name is string => typeof name === "string")
      : [];
    branches.push({
      kind: kindNode === null ? "" : String(kindNode["const"] ?? ""),
      required,
      properties,
    });
  }
  return branches;
}

function sampleForField(name: string, kind: string): unknown {
  if (name === "path") {
    return `src/example-${kind}.ts`;
  }
  const sample = PATCH_FIELD_SAMPLES[name];
  if (sample === undefined) {
    throw new Error(`Shared patch contract has no example sample for required field '${name}'.`);
  }
  return sample;
}

function buildBranchExample(branch: ContractBranch): Record<string, unknown> {
  const example: Record<string, unknown> = { kind: branch.kind };
  for (const name of branch.required) {
    if (name === "kind") {
      continue;
    }
    example[name] = sampleForField(name, branch.kind);
  }
  return example;
}

export function getPatchContractSchemaDocument(): PatchContractSchemaDocument {
  return {
    schemaVersion: "1.0",
    contract: "fasc.patch",
    title: "fasc verified patch input contract",
    description:
      "Single shared CLI/MCP patch contract. `operations` is the exact JSON Schema enforced by the real parser; each entry must match exactly one union branch.",
    operations: toJsonSchemaNode(patchOperationsSchema),
    mode: toJsonSchemaNode(z.enum(PATCH_EXECUTION_MODES)),
    intent: toJsonSchemaNode(z.enum(PATCH_INTENTS)),
    policy: toJsonSchemaNode(patchPolicySchema),
  };
}

export function getPatchContractExample(): PatchContractExampleDocument {
  const branches = readBranches(toJsonSchemaNode(patchOperationsSchema));
  return {
    mode: EXAMPLE_MODE,
    intent: EXAMPLE_INTENT,
    operations: branches.map(buildBranchExample),
  };
}

function describeField(name: string, node: Record<string, unknown> | null): string {
  if (node === null) {
    return `${name} (any)`;
  }
  const type = String(node["type"] ?? "any");
  const description = node["description"];
  const suffix = typeof description === "string" && description.length > 0 ? ` — ${description}` : "";
  return `${name} (${type})${suffix}`;
}

export function formatPatchContractHelp(): string {
  const branches = readBranches(toJsonSchemaNode(patchOperationsSchema));
  const lines: string[] = [
    "Patch operations (single shared CLI/MCP contract; JSON Schema: `fasc schema patch`):",
  ];
  for (const branch of branches) {
    lines.push(`  ${branch.kind}:`);
    for (const name of branch.required) {
      if (name === "kind") {
        continue;
      }
      lines.push(`    ${describeField(name, readRecord(branch.properties[name]))}`);
    }
  }
  lines.push(`  mode (optional): ${PATCH_EXECUTION_MODES.join(" | ")}`);
  lines.push(`  intent (optional): ${PATCH_INTENTS.join(" | ")}`);
  lines.push(
    "  expectedBeforeFingerprint: read it with `fasc patch fingerprint <workspace> <file>` (MCP: get_patch_fingerprint).",
  );
  return `${lines.join("\n")}\n`;
}
