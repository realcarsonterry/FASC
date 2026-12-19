import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UnifiedPublicApiSnapshot } from "../../../src/languages/contracts/public.js";
import { createGoLanguageAdapter } from "../../../src/languages/go/public.js";

/**
 * Task 04 (plan slice 29.4) acceptance evidence for the Go identity producer:
 * the scope is the module import path of the package (never the physical file),
 * the qualified name keeps the receiver so same-named methods cannot collapse,
 * and `internal/` packages stay inside the protected scope because they still
 * have in-module consumers.
 */

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeGoProject(files: Readonly<Record<string, string>>): string {
  const dir = makeTempDir("fasc-go-identity-");
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }
  return dir;
}

async function captureGoSnapshot(
  workspaceRootAbs: string,
): Promise<UnifiedPublicApiSnapshot> {
  const adapter = createGoLanguageAdapter();
  const detected = await adapter.detector.detectProjects({ workspaceRootAbs });
  expect(detected.ok, JSON.stringify(detected)).toBe(true);
  if (!detected.ok) throw new Error("unreachable");
  const projectUnit = detected.value[0];
  if (projectUnit === undefined) throw new Error("detector returned zero project units");
  const opened = await adapter.analysis.openSession({ workspaceRootAbs, projectUnit });
  expect(opened.ok, JSON.stringify(opened)).toBe(true);
  if (!opened.ok) throw new Error("unreachable");
  try {
    const snapshot = await opened.value.capturePublicApi();
    expect(snapshot.ok, JSON.stringify(snapshot)).toBe(true);
    if (!snapshot.ok) throw new Error("unreachable");
    return snapshot.value;
  } finally {
    await opened.value.dispose();
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Go public API logical identity (task 04 / slice 29.4)", () => {
  it("scopes exports by module import path, keeps receiver-qualified names and never exempts internal packages", async () => {
    const snapshot = await captureGoSnapshot(
      writeGoProject({
        "go.mod": "module example.com/identity\n\ngo 1.21\n",
        "lib/lib.go": [
          "package lib",
          "",
          "type Box[T any] struct { value T }",
          "",
          "func (b *Box[T]) Unwrap() T { return b.value }",
          "",
          "func New() *Box[int] { return &Box[int]{value: 1} }",
          "",
        ].join("\n"),
        "internal/secret/secret.go": [
          "package secret",
          "",
          "func Token() string { return \"t\" }",
          "",
        ].join("\n"),
      }),
    );

    expect(snapshot.identityVersion).toBe("go-identity-1.0");

    const identities = snapshot.exports.map((entry) => entry.identity);
    const scopeIds = new Set(identities.map((identity) => identity.scopeId));
    expect(scopeIds.has("example.com/identity/lib")).toBe(true);
    // Internal packages still have in-module consumers, so they stay protected.
    expect(scopeIds.has("example.com/identity/internal/secret")).toBe(true);

    const method = snapshot.exports.find(
      (entry) => entry.identity.qualifiedName === "(*Box[T]).Unwrap",
    );
    expect(method, "pointer receiver must stay visible in the qualified name").toBeDefined();
    expect(method?.name).toBe("Box.Unwrap");
    expect(method?.comparisonSignature).toContain("*Box[T]");

    const token = snapshot.exports.find((entry) => entry.name === "Token");
    expect(token?.identity.scopeId).toBe("example.com/identity/internal/secret");
    expect(token?.identity.projectId).toBe(snapshot.exports[0]?.identity.projectId);
  });

  it("keeps the logical scope fingerprint stable when a file is added inside an already protected package", async () => {
    const base = {
      "go.mod": "module example.com/identity\n\ngo 1.21\n",
      "lib/a.go": "package lib\n\nfunc Foo() int { return 1 }\n",
    };
    const before = await captureGoSnapshot(writeGoProject(base));
    const after = await captureGoSnapshot(
      writeGoProject({
        ...base,
        "lib/b.go": "package lib\n\nfunc Bar() int { return 2 }\n",
      }),
    );

    expect(after.scopeFingerprint).toBe(before.scopeFingerprint);
    expect(after.identityVersion).toBe(before.identityVersion);
  });
});
