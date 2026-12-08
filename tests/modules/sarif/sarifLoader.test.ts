import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ingestSarifFiles,
  SARIF_MAX_FILE_BYTES,
} from "../../../src/modules/sarif/public.js";

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fasc-sarif-test-"));
  tempDirs.push(dir);
  await fs.mkdir(path.join(dir, "src"), { recursive: true });
  await fs.mkdir(path.join(dir, "backend"), { recursive: true });
  await fs.mkdir(path.join(dir, "reports"), { recursive: true });
  await fs.writeFile(path.join(dir, "src", "auth.ts"), "export const auth = 1;\n", "utf8");
  await fs.writeFile(path.join(dir, "src", "billing.ts"), "export const bill = 1;\n", "utf8");
  await fs.writeFile(path.join(dir, "backend", "orders.py"), "def order(): pass\n", "utf8");
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("modules/sarif ingestSarifFiles", () => {
  it("parses CodeQL, SonarQube, Opengrep, and Ruff SARIF 2.1.0 runs with rules lookup, dedupe, suppressions, and workspace file:// URIs", async () => {
    const ws = await makeTempWorkspace();
    const authFileUri = pathToFileURL(path.join(ws, "src", "auth.ts")).href;
    const wsRootUri = `${pathToFileURL(ws).href}/`;

    const multiRunSarif = {
      version: "2.1.0",
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      runs: [
        {
          tool: {
            driver: {
              name: "CodeQL",
              version: "2.17.0",
              rules: [
                {
                  id: "js/sql-injection",
                  defaultConfiguration: { level: "error" },
                  shortDescription: { text: "Database query built from user-controlled sources" },
                  properties: {
                    tags: ["security", "external/cwe/cwe-089"],
                    "security-severity": "9.8",
                  },
                },
              ],
            },
          },
          results: [
            {
              ruleId: "js/sql-injection",
              message: { text: "Unsanitized user input reaches SQL query (CWE-89)." },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: authFileUri },
                    region: { startLine: 42, startColumn: 12 },
                  },
                },
              ],
            },
            // Exact duplicate of the first finding
            {
              ruleId: "js/sql-injection",
              message: { text: "Duplicate finding." },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "src/auth.ts" },
                    region: { startLine: 42, startColumn: 12 },
                  },
                },
              ],
            },
            // Suppressed finding should be skipped
            {
              ruleId: "js/sql-injection",
              message: { text: "Suppressed false positive." },
              suppressions: [{ kind: "inSource", justification: "Validated upstream" }],
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "src/auth.ts" },
                    region: { startLine: 99, startColumn: 1 },
                  },
                },
              ],
            },
          ],
        },
        {
          tool: {
            driver: {
              name: "SonarQube",
              version: "10.6",
              rules: [
                {
                  id: "typescript:S3776",
                  defaultConfiguration: { level: "warning" },
                  properties: { tags: ["maintainability", "complexity"] },
                },
              ],
            },
          },
          originalUriBaseIds: {
            SRCROOT: { uri: wsRootUri },
          },
          results: [
            {
              ruleIndex: 0,
              message: { text: "Refactor this function to reduce cognitive complexity." },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "src/billing.ts", uriBaseId: "SRCROOT" },
                    region: { startLine: 15, startColumn: 1 },
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const secondSarif = {
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "Opengrep",
              version: "1.2.0",
              rules: [
                {
                  id: "python.lang.security.audit.subprocess-shell-true",
                  properties: { category: "security", tags: ["CWE-78"] },
                },
              ],
            },
          },
          results: [
            {
              ruleId: "python.lang.security.audit.subprocess-shell-true",
              level: "error",
              message: { text: "Subprocess call with shell=True." },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "./backend/orders.py" },
                    region: { startLine: 8, startColumn: 5 },
                  },
                },
              ],
            },
          ],
        },
        {
          tool: {
            driver: {
              name: "ruff",
              version: "0.8.0",
              rules: [
                {
                  id: "B006",
                  defaultConfiguration: { level: "note" },
                  properties: { category: "reliability", tags: ["bug"] },
                },
              ],
            },
          },
          results: [
            {
              ruleId: "B006",
              message: { text: "Do not use mutable data structures for argument defaults." },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "backend/orders.py" },
                    region: { startLine: 1, startColumn: 1 },
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    await fs.writeFile(path.join(ws, "reports", "codeql-sonar.sarif"), JSON.stringify(multiRunSarif), "utf8");
    await fs.writeFile(path.join(ws, "reports", "opengrep-ruff.sarif"), JSON.stringify(secondSarif), "utf8");

    const res = await ingestSarifFiles({
      workspaceRootAbs: ws,
      sarifPaths: ["reports/codeql-sonar.sarif", "reports/opengrep-ruff.sarif"],
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.toolNames).toEqual(["CodeQL", "Opengrep", "SonarQube", "ruff"]);
    expect(res.value.sourceFiles).toEqual(["reports/codeql-sonar.sarif", "reports/opengrep-ruff.sarif"]);
    expect(res.value.duplicateCount).toBe(1);
    expect(res.value.suppressedCount).toBe(1);
    expect(res.value.droppedOutsideWorkspaceCount).toBe(0);
    expect(res.value.findings).toHaveLength(4);

    // Sorted by severity (error -> warning -> note), then path
    expect(res.value.findings[0]).toMatchObject({
      toolName: "Opengrep",
      ruleId: "python.lang.security.audit.subprocess-shell-true",
      severity: "error",
      category: "security",
      file: "backend/orders.py",
      line: 8,
      column: 5,
      cweIds: ["CWE-78"],
    });
    expect(res.value.findings[1]).toMatchObject({
      toolName: "CodeQL",
      ruleId: "js/sql-injection",
      severity: "error",
      category: "security",
      file: "src/auth.ts",
      line: 42,
      column: 12,
      cweIds: ["CWE-089", "CWE-89"],
    });
    expect(res.value.findings[2]).toMatchObject({
      toolName: "SonarQube",
      ruleId: "typescript:S3776",
      severity: "warning",
      category: "maintainability",
      file: "src/billing.ts",
      line: 15,
    });
    expect(res.value.findings[3]).toMatchObject({
      toolName: "ruff",
      ruleId: "B006",
      severity: "note",
      category: "reliability",
      file: "backend/orders.py",
      line: 1,
    });
  });

  it("drops outside-workspace, traversal, and host-absolute URIs with zero host path leakage", async () => {
    const ws = await makeTempWorkspace();
    const secretOutside = path.join(os.tmpdir(), "fasc-sarif-secret-leak-check.ts");
    const sarif = {
      version: "2.1.0",
      runs: [
        {
          tool: { driver: { name: "Trivy" } },
          results: [
            {
              ruleId: "TRAVERSAL",
              level: "error",
              message: { text: "Traversal leak attempt" },
              locations: [{ physicalLocation: { artifactLocation: { uri: "../../escape.ts" } } }],
            },
            {
              ruleId: "POSIX_ABS",
              level: "error",
              message: { text: "POSIX absolute leak attempt" },
              locations: [{ physicalLocation: { artifactLocation: { uri: "file:///etc/passwd" } } }],
            },
            {
              ruleId: "WIN_ABS",
              level: "error",
              message: { text: "Windows absolute leak attempt" },
              locations: [{ physicalLocation: { artifactLocation: { uri: "C:/Windows/win.ini" } } }],
            },
            {
              ruleId: "HOST_TMP",
              level: "error",
              message: { text: "Host tmp file uri" },
              locations: [
                { physicalLocation: { artifactLocation: { uri: pathToFileURL(secretOutside).href } } },
              ],
            },
            {
              ruleId: "VALID_IN_WS",
              level: "warning",
              message: { text: "Valid finding inside workspace" },
              locations: [{ physicalLocation: { artifactLocation: { uri: "src/auth.ts" } } }],
            },
          ],
        },
      ],
    };

    await fs.writeFile(path.join(ws, "reports", "trivy.sarif"), JSON.stringify(sarif), "utf8");
    const res = await ingestSarifFiles({
      workspaceRootAbs: ws,
      sarifPaths: ["reports/trivy.sarif"],
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.findings).toHaveLength(1);
    expect(res.value.findings[0]?.file).toBe("src/auth.ts");
    expect(res.value.droppedOutsideWorkspaceCount).toBe(4);
    expect(res.value.limitations).toContain(
      "Dropped 4 SARIF finding(s) referencing paths outside workspace boundary.",
    );

    const serialized = JSON.stringify(res.value);
    expect(serialized).not.toContain("/etc/passwd");
    expect(serialized).not.toContain("win.ini");
    expect(serialized).not.toContain("escape.ts");
    expect(serialized).not.toContain("fasc-sarif-secret-leak-check");
  });

  it("rejects missing file, outside-workspace sarif path, malformed JSON, invalid UTF-8, unsupported version, and oversized files", async () => {
    const ws = await makeTempWorkspace();

    const missing = await ingestSarifFiles({
      workspaceRootAbs: ws,
      sarifPaths: ["reports/does-not-exist.sarif"],
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("SARIF_FILE_NOT_FOUND");

    const outsideInput = await ingestSarifFiles({
      workspaceRootAbs: ws,
      sarifPaths: ["../outside-report.sarif"],
    });
    expect(outsideInput.ok).toBe(false);
    if (!outsideInput.ok) {
      expect(outsideInput.error.code).toBe("SARIF_PATH_OUTSIDE_WORKSPACE");
      expect(outsideInput.error.message).not.toContain("outside-report.sarif");
    }

    await fs.writeFile(path.join(ws, "reports", "bad.sarif"), "{not valid json", "utf8");
    const badJson = await ingestSarifFiles({
      workspaceRootAbs: ws,
      sarifPaths: ["reports/bad.sarif"],
    });
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error.code).toBe("SARIF_INVALID_JSON");

    await fs.writeFile(path.join(ws, "reports", "bad-utf8.sarif"), Buffer.from([0xff, 0xfe, 0x00]));
    const badUtf8 = await ingestSarifFiles({
      workspaceRootAbs: ws,
      sarifPaths: ["reports/bad-utf8.sarif"],
    });
    expect(badUtf8.ok).toBe(false);
    if (!badUtf8.ok) expect(badUtf8.error.code).toBe("SARIF_INVALID_JSON");

    await fs.writeFile(
      path.join(ws, "reports", "v1.sarif"),
      JSON.stringify({ version: "1.0.0", runs: [] }),
      "utf8",
    );
    const oldVer = await ingestSarifFiles({
      workspaceRootAbs: ws,
      sarifPaths: ["reports/v1.sarif"],
    });
    expect(oldVer.ok).toBe(false);
    if (!oldVer.ok) expect(oldVer.error.code).toBe("SARIF_UNSUPPORTED_VERSION");

    // Sparse oversized file (> 16 MiB) rejected before reading into memory
    const hugePath = path.join(ws, "reports", "huge.sarif");
    const handle = await fs.open(hugePath, "w");
    try {
      await handle.truncate(SARIF_MAX_FILE_BYTES + 1024);
    } finally {
      await handle.close();
    }
    const tooLarge = await ingestSarifFiles({
      workspaceRootAbs: ws,
      sarifPaths: ["reports/huge.sarif"],
    });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.error.code).toBe("SARIF_FILE_TOO_LARGE");
  });
});
