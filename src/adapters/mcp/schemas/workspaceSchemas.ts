import { z } from "zod";
import { graphViewSchema, unknownsLimitSchema } from "../../contracts/public.js";
import {
  UNKNOWN_SEVERITIES,
  nonEmptyTrimmedString,
  publicApiModeSchema,
  validatePublicApiScopeFields,
  workspacePathTransformSchema,
} from "./common.js";
import {
  dependencyStrategyStrictSchema,
  dependencyStrategyWireSchema,
} from "./refactorSchemas.js";

export const openWorkspaceWireSchema = z.strictObject({
  workspacePath: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  explainGates: z.boolean().optional(),
  dependencyStrategy: dependencyStrategyWireSchema.optional(),
  publicApiMode: publicApiModeSchema,
  entryFiles: z.array(z.string()).optional(),
  allowProjectTestExecution: z.boolean().optional(),
  allowLocalToolchainExecution: z.boolean().optional(),
  typecheckEngine: z.enum(["builtin", "local"]).optional(),
});

export const openWorkspaceArgsSchema = z
  .strictObject({
    workspacePath: nonEmptyTrimmedString("workspacePath"),
    projectId: nonEmptyTrimmedString("projectId").optional(),
    tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
    explainGates: z.boolean().optional(),
    dependencyStrategy: dependencyStrategyStrictSchema.optional(),
    publicApiMode: publicApiModeSchema,
    entryFiles: z.array(workspacePathTransformSchema).optional(),
    allowProjectTestExecution: z.boolean().optional(),
    allowLocalToolchainExecution: z.boolean().optional(),
    typecheckEngine: z.enum(["builtin", "local"]).optional(),
  })
  .superRefine(validatePublicApiScopeFields);

export const discoverWorkspaceWireSchema = z.strictObject({
  workspacePath: z.string(),
  tsconfigPath: z.string().optional(),
});

export const discoverWorkspaceArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
});

export const dependencySummaryWireSchema = z.strictObject({
  workspacePath: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  topHotspotsLimit: z.number().int().optional(),
  includeEdges: z.boolean().optional(),
  view: graphViewSchema.optional(),
  unknownsLimit: z.number().int().optional(),
  onlyBlocking: z.boolean().optional(),
});

export const dependencySummaryArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  topHotspotsLimit: z.number().int().min(1).max(100).optional(),
  includeEdges: z.boolean().optional(),
  view: graphViewSchema.optional(),
  unknownsLimit: unknownsLimitSchema.optional(),
  onlyBlocking: z.boolean().optional(),
});

export const listUnknownsWireSchema = z.strictObject({
  workspacePath: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  severity: z.enum(UNKNOWN_SEVERITIES).optional(),
  onlyBlocking: z.boolean().optional(),
  file: z.string().optional(),
  offset: z.number().int().optional(),
  limit: z.number().int().optional(),
});

export const listUnknownsArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  severity: z.enum(UNKNOWN_SEVERITIES).optional(),
  onlyBlocking: z.boolean().optional(),
  file: workspacePathTransformSchema.optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const assessArchitectureWireSchema = z.strictObject({
  workspacePath: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  sinceDays: z.number().int().optional(),
  moduleDepth: z.number().int().optional(),
  sarifPaths: z.array(z.string()).optional(),
  includeDeadCode: z.boolean().optional(),
});

export const assessArchitectureArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  sinceDays: z.number().int().min(1).max(3650).optional(),
  moduleDepth: z.number().int().min(1).max(6).optional(),
  sarifPaths: z.array(nonEmptyTrimmedString("sarifPaths[]")).max(20).optional(),
  includeDeadCode: z.boolean().optional(),
});

export type OpenWorkspaceArgs = z.infer<typeof openWorkspaceArgsSchema>;
export type DiscoverWorkspaceArgs = z.infer<typeof discoverWorkspaceArgsSchema>;
export type DependencySummaryArgs = z.infer<typeof dependencySummaryArgsSchema>;
export type ListUnknownsArgs = z.infer<typeof listUnknownsArgsSchema>;
export type AssessArchitectureArgs = z.infer<typeof assessArchitectureArgsSchema>;
