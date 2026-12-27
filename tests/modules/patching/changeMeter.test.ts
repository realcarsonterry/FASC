import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createChangeMeter } from "../../../src/modules/patching/public.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

let root: string;
const a = "a.ts" as WorkspacePath;
const b = "b.ts" as WorkspacePath;
function write(file: WorkspacePath, text: string) {
  fs.writeFileSync(path.join(root, file), text);
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-meter-"));
  write(a, "old");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it("measures against the first version, including a complete restore", () => {
  const meter = createChangeMeter(root, 1, 2);
  expect(meter.capture([a]).ok).toBe(true);
  write(a, "new");
  expect(meter.capture([a]).ok).toBe(true);
  expect(meter.measure()).toMatchObject({ok:true,value:[{action:"modify",changedLines:2}]});
  write(a, "old");
  expect(meter.measure()).toEqual({ok:true,value:[]});
});
it("charges consumers first found during native planning and distinguishes creation", () => {
  const meter = createChangeMeter(root, 2, 3);
  meter.capture([b]);
  write(b, "new");
  meter.capture([a]);
  write(a, "replacement");
  expect(meter.measure()).toMatchObject({ok:true,value:[
    {path:a,action:"modify",removedLines:1,addedLines:1},{path:b,action:"create",changedLines:1},
  ]});
});
it("rejects unplanned consumers above the file cap", () => {
  const meter = createChangeMeter(root, 1, 10);
  meter.capture([a]);
  expect(meter.capture([b])).toMatchObject({ok:false,error:{code:"CHANGESET_ACTUAL_BUDGET_EXCEEDED"}});
});
it("charges all deleted lines", () => {
  const meter = createChangeMeter(root, 1, 100);
  write(a, "old\n".repeat(500));
  meter.capture([a]);
  fs.unlinkSync(path.join(root,a));
  expect(meter.measure()).toMatchObject({ok:false,error:{code:"CHANGESET_ACTUAL_BUDGET_EXCEEDED"}});
});
it("fails closed on read errors and oversized reads", () => {
  const meter = createChangeMeter(root, 2, 100);
  meter.capture([a]);
  fs.mkdirSync(path.join(root,b));
  expect(meter.capture([b])).toMatchObject({ok:false,error:{code:"CHANGESET_DIFF_UNAVAILABLE"}});
  write(a,"x".repeat(2100000));
  expect(meter.measure()).toMatchObject({ok:false,error:{code:"CHANGESET_DIFF_UNAVAILABLE"}});
});
it("rechecks after initial measurement", () => {
  const meter = createChangeMeter(root, 1, 2);
  meter.capture([a]);
  write(a,"one");
  expect(meter.measure().ok).toBe(true);
  write(a,"one\ntwo");
  expect(meter.measure().ok).toBe(false);
});

it.each([[0, 97], [195, 40]])("refuses binary and malformed UTF-8 input (%i, %i)", (first, second) => {
  const meter = createChangeMeter(root, 1, 10);
  expect(meter.capture([a]).ok).toBe(true);
  fs.writeFileSync(path.join(root, a), Buffer.from([first, second]));
  expect(meter.measure()).toMatchObject({ ok: false, error: { code: "CHANGESET_DIFF_UNAVAILABLE" } });
});
