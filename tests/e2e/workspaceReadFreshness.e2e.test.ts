import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";

async function openSession() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-r47-"));
  fs.cpSync("fixtures/polyglot-ecommerce-sample", root, { recursive: true });
  const app = createApplication({ storageMode: "memory" });
  const server = createMcpServerInstance(app);
  const client = new Client({ name: "read-freshness", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.server.connect(b);
  await client.connect(a);
  return {
    root,
    async read(name = "discover_workspace") {
      const response = await client.callTool({ name, arguments: {
        workspacePath: root, ...(name === "assess_architecture" ? { sinceDays: 10 } : {}),
      } });
      const text = (response.content as { text: string }[])[0]?.text ?? "";
      expect(response.isError, text.slice(0, 300)).not.toBe(true);
      return JSON.parse(text) as { cached: boolean; stackInventory: unknown };
    },
    async close() {
      await client.close();
      await server.shutdown();
      await app.dispose();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("R4.7 MCP cache input coverage", () => {
  it.each(["discover_workspace", "get_dependency_summary", "generate_refactor_plan", "assess_architecture"])(
    "refreshes a non-Git contract in %s", async name => {
      const session = await openSession();
      try {
        const before = await session.read(name);
        expect(JSON.stringify(before)).toContain("contracts/orders.openapi.yaml");
        fs.unlinkSync(path.join(session.root, "contracts/orders.openapi.yaml"));
        const after = await session.read(name);
        expect(after.cached).toBe(false);
        expect(JSON.stringify(after)).not.toContain("contracts/orders.openapi.yaml");
      } finally { await session.close(); }
    });
  it.each([
    ["extra.sql", "CREATE TABLE refunds (id INT PRIMARY KEY);"],
    ["billing.proto", 'syntax = "proto3";\nmessage Bill { string id = 1; }'],
  ])("sees added %s without edits to source files", async (file, body) => {
    const session = await openSession();
    try {
      await session.read();
      fs.writeFileSync(path.join(session.root, "contracts", file), body);
      expect(JSON.stringify(await session.read())).toContain("contracts/" + file);
    } finally { await session.close(); }
  });
  it("refreshes inventory-only languages", async () => {
    const session = await openSession();
    try {
      const before = await session.read();
      fs.writeFileSync(path.join(session.root, "Added.java"), "class Added {}\n");
      expect((await session.read()).stackInventory).not.toEqual(before.stackInventory);
    } finally { await session.close(); }
  });
  it("reuses clean Git reads but separates branches at one SHA and bypasses dirty trees", async () => {
    const session = await openSession();
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: session.root, stdio: "ignore" });
      git("init", "-b", "main");
      git("add", ".");
      git("-c", "user.name=fixture", "-c", "user.email=test@example.test", "commit", "-m", "base");
      expect((await session.read()).cached).toBe(false);
      expect((await session.read()).cached).toBe(true);
      git("switch", "-c", "other");
      expect((await session.read()).cached).toBe(false);
      fs.unlinkSync(path.join(session.root, "contracts/schema.sql"));
      expect((await session.read()).cached).toBe(false);
      expect((await session.read()).cached).toBe(false);
    } finally { await session.close(); }
  });
});
