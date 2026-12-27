import { describe, expect, it } from "vitest";
import { unknownApprovalRecordSchema } from "../../../src/adapters/cli/schemas.js";
import { applySafeRefactorArgsSchema } from "../../../src/adapters/mcp/schemas/refactorSchemas.js";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import { TYPESCRIPT_LANGUAGE_ID } from "../../../src/languages/typescript/public.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import type { CompositeChangesetRequest, CompositeSubStepTransform } from "../../../src/workflows/execute-safe-step/compositeChangeTypes.js";
import { buildPreparedCompositeStep } from "../../../src/workflows/execute-safe-step/compositeChangeExecutor.js";
import { planCompositeChangeset } from "../../../src/workflows/execute-safe-step/compositeChangePlan.js";

const project = formatProjectUnitId({ languageId: TYPESCRIPT_LANGUAGE_ID, rootPath: "." });
if (!project.ok) throw new Error("invalid project");
const unit: ProjectUnitDescriptor = {
  projectId: project.value, language: TYPESCRIPT_LANGUAGE_ID, ecosystem: "node", displayName: "unit",
  rootPath: ".", configFiles: [], manifestPath: null, graphGranularity: "file", sourceRoots: ["."],
};
function patch(content: string): CompositeSubStepTransform {
  return { kind: "verifiedPatch", mode: "refactor", intent: "general_refactor",
    operations: [{kind:"create", path:"src/new.ts", content}] };
}
function fingerprint(transform: CompositeSubStepTransform, options: Partial<CompositeChangesetRequest> = {}) {
  const result = planCompositeChangeset({ workspaceRoot: ".", projectUnit: unit,
    request: {kind:"compositeChangeset",intent:"refactor",steps:[{stepId:"one",transform}],...options} });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.plan.planFingerprint;
}
describe("R4.2 composite identity", () => {
  it("binds contents even when counts and paths are identical", () => {
    expect(fingerprint(patch("const a=1"))).not.toBe(fingerprint(patch("const a=2")));
  });
  it.each(["maxTotalFiles","maxTotalChangedLines"])("binds %s", key => {
    expect(fingerprint(patch("a"),{[key]:5})).not.toBe(fingerprint(patch("a")));
  });
  it("binds native options", () => {
    const move = {kind:"moveSymbol",symbolId:"sym:v1|a.ts|function|f",targetFile:"b.ts"} as const;
    expect(fingerprint(move)).not.toBe(fingerprint({...move,preserveReExport:true}));
  });
  it("binds hunk text", () => {
    const edit = (newText: string): CompositeSubStepTransform => ({
      kind:"verifiedPatch",mode:"refactor",intent:"general_refactor",operations:[
        {kind:"edit_hunks",path:"a.ts",expectedBeforeFingerprint:"a".repeat(64),hunks:[{oldText:"a",newText}]},
      ],
    });
    expect(fingerprint(edit("b"))).not.toBe(fingerprint(edit("c")));
  });
  it("is stable for equivalent input and does not expose content in the identifier", () => {
    expect(fingerprint(patch("secret"))).toMatch(/^[a-f0-9]{64}$/);
    expect(fingerprint(patch("secret"))).toBe(fingerprint(patch("secret"),{maxTotalFiles:20,maxTotalChangedLines:600}));
  });
  it("parses the same dedicated approval through both adapters", () => {
    const record = {unknownId:"u",sourceFingerprint:"a".repeat(64),approvedBy:"reviewer",reason:"reviewed",
      scope:{operation:"compositeChangeset",projectId:unit.projectId,revision:"a".repeat(40),planFingerprint:fingerprint(patch("x"))}};
    expect(unknownApprovalRecordSchema.safeParse(record).success).toBe(true);
    const result = applySafeRefactorArgsSchema.safeParse({workspacePath:".", operation:"compositeChangeset",
      compositeChangeset:{intent:"refactor",steps:[{stepId:"one",transform:patch("x")}]}, approvedUnknowns:[record]});
    if (!result.success) throw result.error;
    expect(result.data.approvedUnknowns?.[0]?.scope).toEqual(record.scope);
  });
});

it("R4.2 accepts only the exact plan, revision and project, including after caller mutation", () => {
  const operation = {kind:"create" as const,path:"a.ts",content:"initial"};
  const result = planCompositeChangeset({workspaceRoot:".",projectUnit:unit,
    request:{kind:"compositeChangeset",intent:"refactor",steps:[{stepId:"s",transform:{
      kind:"verifiedPatch",mode:"refactor",intent:"general_refactor",operations:[operation],
    }}]}});
  if (!result.ok) throw new Error(result.error.message);
  operation.content = "later";
  const { plan, executableSteps } = result.value;
  expect(JSON.stringify(executableSteps)).toContain("initial");
  expect(JSON.stringify(plan)).not.toContain("initial");
  const prepared = buildPreparedCompositeStep(plan, unit, "rev");
  const scope = {operation:"compositeChangeset" as const, projectId:unit.projectId,
    revision:"rev",planFingerprint:plan.planFingerprint};
  expect(prepared.matchesApprovalScope(scope)).toBe(true);
  expect(prepared.matchesApprovalScope({...scope,revision:"changed"})).toBe(false);
  expect(prepared.matchesApprovalScope({...scope,projectId:"another"})).toBe(false);
  expect(prepared.matchesApprovalScope({...scope,planFingerprint:"not-this-plan"})).toBe(false);
  expect(prepared.matchesApprovalScope({operation:"verifiedPatch",planFingerprint:plan.planFingerprint})).toBe(false);
});
