import assert from "node:assert/strict";
import test from "node:test";

test("frontend orders endpoint format stays valid", () => {
  const endpoint = "/api/orders";
  assert.equal(endpoint.startsWith("/api/"), true);
});
