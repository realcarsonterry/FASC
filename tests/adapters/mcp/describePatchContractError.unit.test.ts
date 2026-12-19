import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { createMcpServerInstance } from "../../../src/adapters/mcp/index.js";
import { createApplication } from "../../../src/composition/createApplication.js";

/**
 * R1-02: `describe_patch_contract` must never leak an unexpected throw as a JSON-RPC
 * protocol error. `getPatchContractExample()` derives the example from the shared schema and
 * throws when a required field has no registered sample, so the tool handler needs a
 * `formatUnexpectedToolError` fallback identical to `get_patch_fingerprint`.
 */
vi.mock("../../../src/adapters/contracts/public.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getPatchContractExample: (): never => {
      throw new Error("synthetic contract example derivation failure");
    },
  };
});

function extractText(result: unknown): string {
  const content = (result as { readonly content?: unknown }).content as
    | readonly { readonly type: string; readonly text?: string }[]
    | undefined;
  return content?.[0]?.text ?? "";
}

describe("describe_patch_contract unexpected-failure fallback", () => {
  it("returns an isError tool result instead of a JSON-RPC protocol error", async () => {
    const app = createApplication({ storageMode: "memory" });
    const handle = createMcpServerInstance(app, { maxCacheEntries: 4 });
    const client = new Client({ name: "describe-contract-error-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([handle.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const raw = await client.callTool({
        name: "describe_patch_contract",
        arguments: {},
      });
      expect(raw.isError).toBe(true);
      const payload = JSON.parse(extractText(raw)) as {
        readonly ok: boolean;
        readonly error: { readonly code: string; readonly message: string };
      };
      expect(payload.ok).toBe(false);
      expect(payload.error.code).toBe("UNEXPECTED_TOOL_ERROR");
      expect(payload.error.message).toContain("synthetic contract example derivation failure");
      expect(payload.error.message).not.toMatch(/(?<![A-Za-z0-9_])[A-Za-z]:\\/);
    } finally {
      await client.close();
      await handle.shutdown();
      await app.dispose();
    }
  }, 60_000);
});
