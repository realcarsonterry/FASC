import type { ProjectRootPath } from "../../../shared/languageId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { DependencyGraphReport, ResidualUnknown } from "./types.js";

export type FileEntryRole =
  | "standard"
  | "public_entry"
  | "dynamic_entry"
  | "config_or_plugin";

export type FileDeletionRiskCode =
  | "blocking_unknown_eval"
  | "blocking_unknown_dynamic_execution"
  | "blocking_unknown_dynamic_import"
  | "blocking_unknown_metaprogramming"
  | "blocking_unknown_unsupported_syntax"
  | "blocking_unknown_other"
  | "reflection_or_metaprogramming"
  | "project_dynamic_import_uncertainty"
  | "public_entry_role"
  | "dynamic_entry_role"
  | "config_or_plugin_role"
  | "graph_coverage_incomplete";

export interface FileDeletionRiskItem {
  readonly code: FileDeletionRiskCode;
  readonly summary: string;
  readonly sourceFile: WorkspacePath;
  readonly unknownId?: string;
}

export interface FileDeletionRiskProfile {
  readonly file: WorkspacePath;
  readonly consumers: readonly WorkspacePath[];
  readonly runtimeConsumerCount: number;
  readonly isZeroIncomingReferences: boolean;
  readonly entryRole: FileEntryRole;
  readonly unknownIds: readonly string[];
  readonly risks: readonly FileDeletionRiskItem[];
  readonly riskReasons: readonly FileDeletionRiskCode[];
  readonly requiresHumanApproval: boolean;
}

export interface AssessFileDeletionRisksInput {
  readonly targetFiles: readonly WorkspacePath[];
  readonly dependencyGraph: DependencyGraphReport | null;
  readonly unknowns: readonly ResidualUnknown[];
  readonly projectRootPath?: ProjectRootPath;
  readonly knownEntryFiles?: readonly WorkspacePath[];
  readonly configFiles?: readonly WorkspacePath[];
}

const DYNAMIC_ENTRY_SEGMENTS = new Set([
  "plugins",
  "plugin",
  "entrypoints",
  "entries",
  "bin",
  "workers",
]);

const CONFIG_OR_PLUGIN_SEGMENTS = new Set(["config", "hooks", "scripts"]);

const DYNAMIC_ENTRY_BASENAME = /^(?:main|cli|__main__|entrypoint)\.[^.]+$/i;
const DYNAMIC_ENTRY_SUFFIX = /\.(?:entry|plugin|worker)\.[^.]+$/i;
const CONFIG_BASENAME = /\.config\.[^.]+$/i;
const PUBLIC_INDEX_RELPATH = /^(?:src\/)?(?:index\.[^./]+|__init__\.py)$/i;

function toProjectRelativePath(file: WorkspacePath, projectRootPath?: ProjectRootPath): string {
  if (projectRootPath === undefined || projectRootPath === ".") {
    return file;
  }
  const prefix = `${projectRootPath}/`;
  return file.startsWith(prefix) ? file.slice(prefix.length) : file;
}

function classifyFileEntryRole(
  file: WorkspacePath,
  projectRootPath: ProjectRootPath | undefined,
  knownEntrySet: ReadonlySet<WorkspacePath>,
  configFileSet: ReadonlySet<WorkspacePath>,
): FileEntryRole {
  const rel = toProjectRelativePath(file, projectRootPath);
  const segments = rel.split("/");
  const baseName = segments[segments.length - 1] ?? rel;
  const dirSegments = segments.slice(0, -1).map((seg) => seg.toLowerCase());

  if (
    configFileSet.has(file) ||
    CONFIG_BASENAME.test(baseName) ||
    dirSegments.some((seg) => CONFIG_OR_PLUGIN_SEGMENTS.has(seg))
  ) {
    return "config_or_plugin";
  }

  const isGoCmdMain =
    dirSegments[0] === "cmd" && baseName.toLowerCase() === "main.go";
  if (
    isGoCmdMain ||
    DYNAMIC_ENTRY_BASENAME.test(baseName) ||
    DYNAMIC_ENTRY_SUFFIX.test(baseName) ||
    dirSegments.some((seg) => DYNAMIC_ENTRY_SEGMENTS.has(seg))
  ) {
    return "dynamic_entry";
  }

  if (knownEntrySet.has(file) || PUBLIC_INDEX_RELPATH.test(rel)) {
    return "public_entry";
  }

  return "standard";
}

function mapBlockingUnknownCode(unknown: ResidualUnknown): FileDeletionRiskCode {
  if (unknown.category === "eval_call" || unknown.rawCategory === "eval_call") {
    return "blocking_unknown_eval";
  }
  if (unknown.category === "new_function" || unknown.category === "dynamic_execution") {
    return "blocking_unknown_dynamic_execution";
  }
  if (unknown.category === "dynamic_import") {
    return "blocking_unknown_dynamic_import";
  }
  if (unknown.category === "metaprogramming") {
    return "blocking_unknown_metaprogramming";
  }
  if (unknown.category === "unsupported_syntax") {
    return "blocking_unknown_unsupported_syntax";
  }
  return "blocking_unknown_other";
}

function collectRoleRisk(file: WorkspacePath, entryRole: FileEntryRole): FileDeletionRiskItem | null {
  if (entryRole === "dynamic_entry") {
    return {
      code: "dynamic_entry_role",
      sourceFile: file,
      summary: `File '${file}' matches dynamic entry/plugin/CLI role and may be invoked outside the static import graph.`,
    };
  }
  if (entryRole === "config_or_plugin") {
    return {
      code: "config_or_plugin_role",
      sourceFile: file,
      summary: `File '${file}' matches configuration/hook/script role and may be loaded dynamically by tooling or runtime.`,
    };
  }
  if (entryRole === "public_entry") {
    return {
      code: "public_entry_role",
      sourceFile: file,
      summary: `File '${file}' is a public entry point; deleting it may break external consumers even with zero internal incoming edges.`,
    };
  }
  return null;
}

function collectUnknownRisksForFile(
  file: WorkspacePath,
  unknowns: readonly ResidualUnknown[],
  risks: FileDeletionRiskItem[],
  unknownIds: Set<string>,
): void {
  const externalDynamicImporters: ResidualUnknown[] = [];
  for (const item of unknowns) {
    if (item.file === file) {
      if (item.severity === "blocking") {
        unknownIds.add(item.id);
        risks.push({
          code: mapBlockingUnknownCode(item),
          sourceFile: item.file,
          unknownId: item.id,
          summary: `[${item.category}] ${item.file}:${String(item.position.line)}:${String(item.position.column)} — ${item.reason}`,
        });
      } else if (item.category === "metaprogramming") {
        unknownIds.add(item.id);
        risks.push({
          code: "reflection_or_metaprogramming",
          sourceFile: item.file,
          unknownId: item.id,
          summary: `[${item.category}] ${item.file}:${String(item.position.line)}:${String(item.position.column)} — ${item.reason}`,
        });
      }
      continue;
    }
    if (item.category === "dynamic_import") {
      externalDynamicImporters.push(item);
    }
  }

  if (externalDynamicImporters.length > 0) {
    const first = externalDynamicImporters[0];
    const sourceFiles = [...new Set(externalDynamicImporters.map((item) => item.file))].sort(
      compareWorkspacePaths,
    );
    for (const item of externalDynamicImporters) {
      unknownIds.add(item.id);
    }
    risks.push({
      code: "project_dynamic_import_uncertainty",
      sourceFile: first !== undefined ? first.file : file,
      ...(first !== undefined ? { unknownId: first.id } : {}),
      summary: `Project contains unresolved dynamic import(s) in [${sourceFiles.join(", ")}]; static zero incoming references cannot prove '${file}' is unreachable at runtime.`,
    });
  }
}

function derivePackageDir(file: WorkspacePath): string {
  const slash = file.lastIndexOf("/");
  return slash > 0 ? file.slice(0, slash) : ".";
}

function buildSingleFileProfile(
  file: WorkspacePath,
  input: AssessFileDeletionRisksInput,
  graphFileSet: ReadonlySet<WorkspacePath>,
  knownEntrySet: ReadonlySet<WorkspacePath>,
  configFileSet: ReadonlySet<WorkspacePath>,
): FileDeletionRiskProfile {
  const isPackageGranularity = input.dependencyGraph?.graphGranularity === "package";
  const filePkgDir = derivePackageDir(file);
  const incomingEdges =
    input.dependencyGraph !== null
      ? input.dependencyGraph.edges.filter(
          (edge) => edge.to === file || (isPackageGranularity && (edge.to as string) === filePkgDir),
        )
      : [];
  const consumers = [...new Set(incomingEdges.map((edge) => edge.from))].sort(compareWorkspacePaths);
  const runtimeConsumerCount = new Set(
    incomingEdges.filter((edge) => edge.kind === "runtime").map((edge) => edge.from),
  ).size;
  const entryRole = classifyFileEntryRole(
    file,
    input.projectRootPath,
    knownEntrySet,
    configFileSet,
  );

  const risks: FileDeletionRiskItem[] = [];
  const unknownIds = new Set<string>();
  collectUnknownRisksForFile(file, input.unknowns, risks, unknownIds);

  const roleRisk = collectRoleRisk(file, entryRole);
  if (roleRisk !== null) {
    risks.push(roleRisk);
  }

  if (input.dependencyGraph === null || !graphFileSet.has(file) || isPackageGranularity) {
    risks.push({
      code: "graph_coverage_incomplete",
      sourceFile: file,
      summary:
        input.dependencyGraph === null
          ? `Static dependency graph is unavailable; deletion of '${file}' requires conservative human approval.`
          : isPackageGranularity
            ? `Package-granularity dependency graph only captures file -> package imports and lacks exact file-level consumer evidence for '${file}'; file-level impact is incomplete and deletion requires human approval.`
            : `Target file '${file}' is outside static dependency graph coverage; deletion requires conservative human approval.`,
    });
  }

  const riskReasons = [...new Set(risks.map((item) => item.code))].sort() as FileDeletionRiskCode[];
  return {
    file,
    consumers,
    runtimeConsumerCount,
    isZeroIncomingReferences: consumers.length === 0,
    entryRole,
    unknownIds: [...unknownIds].sort(),
    risks,
    riskReasons,
    requiresHumanApproval: riskReasons.length > 0,
  };
}

export function assessFileDeletionRisks(
  input: AssessFileDeletionRisksInput,
): readonly FileDeletionRiskProfile[] {
  const uniqueFiles = [...new Set(input.targetFiles)].sort(compareWorkspacePaths);
  const graphFileSet = new Set<WorkspacePath>(
    input.dependencyGraph !== null ? input.dependencyGraph.files.map((item) => item.path) : [],
  );
  const knownEntrySet = new Set<WorkspacePath>(input.knownEntryFiles ?? []);
  const configFileSet = new Set<WorkspacePath>(input.configFiles ?? []);

  return uniqueFiles.map((file) =>
    buildSingleFileProfile(file, input, graphFileSet, knownEntrySet, configFileSet),
  );
}
