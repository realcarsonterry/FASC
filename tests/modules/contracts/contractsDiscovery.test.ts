import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import {
  discoverWorkspaceContracts,
  parseOpenApiContract,
  parseProtobufContract,
  parseSqlSchemaContract,
} from "../../../src/modules/contracts/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../../src/shared/languageId.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("cross-language contracts module (Tier 0 static)", () => {
  it("parses OpenAPI YAML/JSON, Protobuf, and SQL DDL while ignoring non-OpenAPI YAML/JSON", () => {
    const openApiYaml = parseOpenApiContract(
      "contracts/orders.openapi.yaml" as WorkspacePath,
      [
        'openapi: "3.0.3"',
        "info:",
        "  title: Orders API",
        "paths:",
        "  /api/orders:",
        "    get:",
        "      summary: List orders",
        "    post:",
        "      summary: Create order",
        "components:",
        "  schemas:",
        "    OrderRecord:",
        "      type: object",
        "      properties:",
        "        id:",
        "          type: string",
      ].join("\n"),
    );
    expect(openApiYaml).not.toBeNull();
    expect(openApiYaml?.title).toBe("Orders API");
    expect(openApiYaml?.symbols).toHaveLength(3);
    expect(openApiYaml?.symbols.some((s) => s.kind === "endpoint" && s.name === "/api/orders" && s.method === "GET")).toBe(true);
    expect(openApiYaml?.symbols.some((s) => s.kind === "endpoint" && s.name === "/api/orders" && s.method === "POST")).toBe(true);
    expect(openApiYaml?.symbols.some((s) => s.kind === "schema" && s.name === "OrderRecord")).toBe(true);
    expect(openApiYaml?.symbols.some((s) => s.name === "type" || s.name === "properties")).toBe(false);

    const openApiJson = parseOpenApiContract(
      "contracts/users.openapi.json" as WorkspacePath,
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Users API" },
        paths: { "/api/users": { get: {} } },
        components: { schemas: { UserProfile: { type: "object" } } },
      }),
    );
    expect(openApiJson?.symbols).toHaveLength(2);

    // Non-OpenAPI YAML/JSON must produce zero false positives
    expect(parseOpenApiContract("deploy/docker-compose.yml" as WorkspacePath, "services:\n  api:\n    image: node\n")).toBeNull();
    expect(parseOpenApiContract("package.json" as WorkspacePath, '{"name":"app"}')).toBeNull();

    const proto = parseProtobufContract(
      "contracts/billing.proto" as WorkspacePath,
      [
        'syntax = "proto3";',
        "package acme.billing;",
        "// comment service Fake {}",
        "service BillingService {",
        "  rpc ChargeOrder (ChargeRequest) returns (ChargeReply);",
        "}",
        "message ChargeRequest { string id = 1; }",
      ].join("\n"),
    );
    expect(proto?.packageName).toBe("acme.billing");
    expect(proto?.symbols.some((s) => s.kind === "service" && s.name === "BillingService")).toBe(true);
    expect(proto?.symbols.some((s) => s.kind === "rpc" && s.name === "BillingService.ChargeOrder")).toBe(true);
    expect(proto?.symbols.some((s) => s.kind === "message" && s.name === "ChargeRequest")).toBe(true);

    const sql = parseSqlSchemaContract(
      "contracts/schema.sql" as WorkspacePath,
      [
        "-- CREATE TABLE ignored_comment (id int);",
        "CREATE TABLE IF NOT EXISTS public.orders (id TEXT PRIMARY KEY);",
        "CREATE TABLE order_items (id TEXT PRIMARY KEY);",
      ].join("\n"),
    );
    expect(sql?.symbols.map((s) => s.name)).toEqual(["orders", "order_items"]);
  });

  it("distinguishes deterministic vs inferred impact links and emits cross_language_boundary unknowns", async () => {
    const rootDir = createTempDir("fasc-contracts-scan-");
    writeFiles(rootDir, {
      "contracts/orders.openapi.yaml": [
        'openapi: "3.0.3"',
        "info:",
        "  title: Orders",
        "paths:",
        "  /api/orders:",
        "    get:",
        "      summary: List",
        "components:",
        "  schemas:",
        "    OrderPayload:",
        "      type: object",
      ].join("\n"),
      "contracts/billing.proto": [
        'syntax = "proto3";',
        "package billing;",
        "service BillingRpc {",
        "  rpc SubmitInvoice (InvoiceMsg) returns (InvoiceMsg);",
        "}",
        "message InvoiceMsg { string id = 1; }",
      ].join("\n"),
      "contracts/schema.sql": "CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY);\n",
      "frontend/src/api.ts": [
        '// Contract: contracts/orders.openapi.yaml',
        'export const ORDERS_URL = "/api/orders";',
        "export interface OrderPayload { id: string; }",
      ].join("\n"),
      "backend/app/orders.py": [
        "import billing_pb2",
        'ROUTE = "/api/orders"',
        'QUERY = "SELECT id FROM orders"',
      ].join("\n"),
    });

    const projects: readonly ProjectUnitDescriptor[] = [
      {
        projectId: "typescript:frontend" as ProjectUnitId,
        language: "typescript" as LanguageId,
        ecosystem: "node",
        displayName: "TS",
        rootPath: "frontend" as ProjectRootPath,
        configFiles: ["frontend/tsconfig.json" as WorkspacePath],
        sourceRoots: ["frontend" as ProjectRootPath],
        manifestPath: null,
        graphGranularity: "file",
      },
      {
        projectId: "python:backend" as ProjectUnitId,
        language: "python" as LanguageId,
        ecosystem: "python",
        displayName: "PY",
        rootPath: "backend" as ProjectRootPath,
        configFiles: ["backend/pyproject.toml" as WorkspacePath],
        sourceRoots: ["backend" as ProjectRootPath],
        manifestPath: null,
        graphGranularity: "file",
      },
    ];

    const result = await discoverWorkspaceContracts({ workspaceRootAbs: rootDir, projects });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.assets.map((a) => a.path)).toEqual([
      "contracts/billing.proto",
      "contracts/orders.openapi.yaml",
      "contracts/schema.sql",
    ]);

    const deterministicLinks = result.value.impactLinks.filter((l) => l.confidence === "deterministic");
    const inferredLinks = result.value.impactLinks.filter((l) => l.confidence === "inferred");

    expect(deterministicLinks.some((l) => l.file === "frontend/src/api.ts" && l.assetPath === "contracts/orders.openapi.yaml")).toBe(true);
    expect(deterministicLinks.some((l) => l.file === "backend/app/orders.py" && l.assetPath === "contracts/billing.proto")).toBe(true);

    expect(inferredLinks.some((l) => l.file === "frontend/src/api.ts" && l.matchedSymbol === "/api/orders")).toBe(true);
    expect(inferredLinks.some((l) => l.file === "backend/app/orders.py" && l.matchedSymbol === "/api/orders")).toBe(true);
    expect(inferredLinks.some((l) => l.file === "backend/app/orders.py" && l.matchedSymbol === "orders")).toBe(true);

    // Every inferred link produces a cross_language_boundary unknown
    expect(result.value.unknowns.length).toBeGreaterThan(0);
    expect(result.value.unknowns.every((u) => u.category === "cross_language_boundary")).toBe(true);
  });
});
