import path from "node:path";
import { SyntaxKind } from "ts-morph";
import type { Node, SourceFile } from "ts-morph";
import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { scanConsumerUpdates } from "./consumerReferenceScanner.js";
import type { ConsumerScanResult } from "./consumerReferenceScanner.js";
import { detectIntroducedCycle } from "./cycleGuard.js";
import type { DirectedEdge } from "./cycleGuard.js";
import type {
  ImportExtensionStyle,
  MoveSymbolPlanPayload,
  MoveSymbolTransformPlan,
  PlannedFileChange,
  PlannedReExport,
  RefactoringError,
  TransformPlanPayload,
} from "../../contracts/public.js";
import { serializeTransformPlanPayload } from "./supportMatrix.js";
import type { CheckedMoveCandidate } from "./supportChecker.js";

const TS_EXT_PATTERN = /\.(?:ts|tsx|mts|cts)$/i;
const JS_EXT_PATTERN = /\.(?:js|jsx|mjs|cjs)$/i;
const NODE_ESM_MODES = new Set(["NodeNext", "Node16"]);

function countRelativeSpecifierExtensions(files: readonly SourceFile[]): {
  tsCount: number;
  jsCount: number;
  bareCount: number;
} {
  let tsCount = 0;
  let jsCount = 0;
  let bareCount = 0;

  for (const file of files) {
    for (const imp of file.getImportDeclarations()) {
      const spec = imp.getModuleSpecifierValue();
      if (!spec.startsWith(".")) {
        continue;
      }
      if (TS_EXT_PATTERN.test(spec)) {
        tsCount += 1;
      } else if (JS_EXT_PATTERN.test(spec)) {
        jsCount += 1;
      } else {
        bareCount += 1;
      }
    }
    if (tsCount + jsCount + bareCount > 0) {
      break;
    }
  }
  return { tsCount, jsCount, bareCount };
}

export function resolveImportExtensionStyle(
  managedProject: ManagedTsProject,
  sourceFile: SourceFile,
): ImportExtensionStyle {
  const opts = managedProject.getCompilerOptionsFingerprint().options;
  if (opts.allowImportingTsExtensions === true) {
    return "ts-extension";
  }
  if (
    (opts.moduleResolution !== null && NODE_ESM_MODES.has(opts.moduleResolution)) ||
    (opts.module !== null && NODE_ESM_MODES.has(opts.module))
  ) {
    return "js-extension";
  }

  const counts = countRelativeSpecifierExtensions([
    sourceFile,
    ...managedProject.getWorkspaceSourceFiles().map((entry) => entry.sourceFile),
  ]);
  if (counts.tsCount > 0 && counts.tsCount >= counts.jsCount && counts.tsCount >= counts.bareCount) {
    return "ts-extension";
  }
  if (counts.jsCount > 0 && counts.jsCount >= counts.bareCount) {
    return "js-extension";
  }
  return "extensionless";
}

function mapExtensionForStyle(filePath: string, style: ImportExtensionStyle): string {
  if (style === "ts-extension") {
    return filePath;
  }
  if (style === "extensionless") {
    return filePath.replace(TS_EXT_PATTERN, "");
  }
  if (filePath.endsWith(".mts")) {
    return `${filePath.slice(0, -4)}.mjs`;
  }
  if (filePath.endsWith(".cts")) {
    return `${filePath.slice(0, -4)}.cjs`;
  }
  if (filePath.endsWith(".tsx")) {
    return `${filePath.slice(0, -4)}.js`;
  }
  if (filePath.endsWith(".ts")) {
    return `${filePath.slice(0, -3)}.js`;
  }
  return filePath;
}

export function buildRelativeModuleSpecifier(
  fromFile: WorkspacePath,
  toFile: WorkspacePath,
  style: ImportExtensionStyle,
): string {
  const fromDir = path.posix.dirname(fromFile);
  const rawRelative = path.posix.relative(fromDir === "." ? "" : fromDir, toFile);
  const prefixed = rawRelative.startsWith(".") ? rawRelative : `./${rawRelative}`;
  return mapExtensionForStyle(prefixed, style);
}

export function computeTransformPlanFingerprint(payload: TransformPlanPayload): string {
  return computeContentFingerprint(serializeTransformPlanPayload(payload));
}

function isNodeInsideLocalExportDeclaration(node: Node): boolean {
  const exportDecl = node.getFirstAncestorByKind(SyntaxKind.ExportDeclaration);
  return exportDecl !== undefined && !exportDecl.hasModuleSpecifier();
}

function checkSourceStillReferencesSymbol(
  managedProject: ManagedTsProject,
  candidate: CheckedMoveCandidate,
): boolean {
  const referencedSymbols = managedProject
    .getLanguageService()
    .findReferences(candidate.indexedSymbol.referenceTargetNode);

  const stmtStart = candidate.statement.getStart();
  const stmtEnd = candidate.statement.getEnd();

  for (const referencedSymbol of referencedSymbols) {
    for (const ref of referencedSymbol.getReferences()) {
      if (ref.getSourceFile() !== candidate.sourceFile) {
        continue;
      }
      const node = ref.getNode();
      const pos = node.getStart();
      if (pos >= stmtStart && pos <= stmtEnd) {
        continue;
      }
      if (!isNodeInsideLocalExportDeclaration(node)) {
        return true;
      }
    }
  }
  return false;
}

function buildSimulatedEdgeChanges(
  managedProject: ManagedTsProject,
  candidate: CheckedMoveCandidate,
  reExport: PlannedReExport | null,
  sourceStillReferencesSymbol: boolean,
  consumerScan: ConsumerScanResult,
): { readonly addedEdges: readonly DirectedEdge[]; readonly removedEdges: readonly DirectedEdge[] } {
  const addedEdges: DirectedEdge[] = [];
  const removedEdges: DirectedEdge[] = [];

  if (reExport !== null || sourceStillReferencesSymbol) {
    addedEdges.push({ from: candidate.sourcePath, to: candidate.targetPath });
  }
  for (const impDep of candidate.semanticAnalysis.importDependencies) {
    const depFile = impDep.importDeclaration.getModuleSpecifierSourceFile();
    const depPath = depFile !== undefined ? managedProject.resolveWorkspacePath(depFile) : null;
    if (depPath !== null && depPath !== candidate.targetPath) {
      addedEdges.push({ from: candidate.targetPath, to: depPath });
    }
  }
  if (candidate.semanticAnalysis.exportedLocalDependencies.length > 0) {
    addedEdges.push({ from: candidate.targetPath, to: candidate.sourcePath });
  }
  for (const consumerPath of consumerScan.affectedConsumers.keys()) {
    if (consumerPath !== candidate.targetPath) {
      addedEdges.push({ from: consumerPath, to: candidate.targetPath });
    }
  }
  for (const consumerPath of consumerScan.consumersDroppingSourceEdge) {
    removedEdges.push({ from: consumerPath, to: candidate.sourcePath });
  }

  return { addedEdges, removedEdges };
}

function buildPlannedFileChanges(
  candidate: CheckedMoveCandidate,
  affectedConsumers: ReadonlyMap<WorkspacePath, SourceFile>,
): {
  readonly fileChanges: readonly PlannedFileChange[];
  readonly expectedFileFingerprints: Readonly<Record<string, string | null>>;
} {
  const expectedFileFingerprints: Record<string, string | null> = {
    [candidate.sourcePath]: candidate.sourceFingerprint,
    [candidate.targetPath]: candidate.targetFingerprint,
  };
  const fileChanges: PlannedFileChange[] = [
    {
      file: candidate.sourcePath,
      action: "modify",
      role: "source",
      expectedBeforeFingerprint: candidate.sourceFingerprint,
    },
    {
      file: candidate.targetPath,
      action: candidate.targetSourceFile === null ? "create" : "modify",
      role: "target",
      expectedBeforeFingerprint: candidate.targetFingerprint,
    },
  ];

  const sortedConsumers = [...affectedConsumers.entries()].sort(([left], [right]) =>
    compareWorkspacePaths(left, right),
  );
  for (const [consumerPath, consumerFile] of sortedConsumers) {
    if (consumerPath === candidate.targetPath) {
      continue;
    }
    const fingerprint = computeContentFingerprint(consumerFile.getFullText());
    expectedFileFingerprints[consumerPath] = fingerprint;
    fileChanges.push({
      file: consumerPath,
      action: "modify",
      role: "consumer",
      expectedBeforeFingerprint: fingerprint,
    });
  }

  return { fileChanges, expectedFileFingerprints };
}

function assembleTransformPlan(params: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedMoveCandidate;
  readonly preserveReExport: boolean;
  readonly sourceStillReferencesSymbol: boolean;
  readonly extensionStyle: ImportExtensionStyle;
  readonly reExport: PlannedReExport | null;
  readonly consumerScan: ConsumerScanResult;
}): MoveSymbolTransformPlan {
  const {
    managedProject,
    candidate,
    preserveReExport,
    sourceStillReferencesSymbol,
    extensionStyle,
    reExport,
    consumerScan,
  } = params;
  const { fileChanges, expectedFileFingerprints } = buildPlannedFileChanges(
    candidate,
    consumerScan.affectedConsumers,
  );
  const movedPrivateSymbols = candidate.semanticAnalysis.movedPrivateBindings.map((b) => b.name);
  const payload: MoveSymbolPlanPayload = {
    schemaVersion: "1.0",
    operation: "moveSymbol",
    tsconfigPath: managedProject.tsconfigPath,
    symbolId: candidate.indexedSymbol.symbolId,
    symbolName: candidate.indexedSymbol.name,
    symbolKind: candidate.symbolKind,
    isTypeOnlySymbol: candidate.isTypeOnlySymbol,
    wasExported: candidate.indexedSymbol.isExported,
    preserveReExport,
    sourceStillReferencesSymbol,
    sourceFile: candidate.sourcePath,
    targetFile: candidate.targetPath,
    targetExisted: candidate.targetSourceFile !== null,
    sourceFingerprint: candidate.sourceFingerprint,
    expectedFileFingerprints,
    importExtensionStyle: extensionStyle,
    reExport,
    importUpdates: consumerScan.importUpdates,
    fileChanges,
    ...(movedPrivateSymbols.length > 0 ? { movedPrivateSymbols } : {}),
    ...(candidate.closure !== undefined ? { closure: candidate.closure } : {}),
    ...(candidate.allowPlainClass !== undefined
      ? { allowPlainClass: candidate.allowPlainClass }
      : {}),
  };
  return {
    ...payload,
    planFingerprint: computeTransformPlanFingerprint(payload),
  };
}

export function buildMoveSymbolPlan(input: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedMoveCandidate;
  readonly preserveReExport: boolean;
}): Result<MoveSymbolTransformPlan, RefactoringError> {
  const { managedProject, candidate, preserveReExport } = input;
  const extensionStyle = resolveImportExtensionStyle(managedProject, candidate.sourceFile);
  const wasExported = candidate.indexedSymbol.isExported;
  const sourceStillReferencesSymbol = checkSourceStillReferencesSymbol(managedProject, candidate);

  const reExport: PlannedReExport | null =
    wasExported && preserveReExport
      ? {
          file: candidate.sourcePath,
          targetSpecifier: buildRelativeModuleSpecifier(
            candidate.sourcePath,
            candidate.targetPath,
            extensionStyle,
          ),
          symbolName: candidate.indexedSymbol.name,
          isTypeOnly: candidate.isTypeOnlySymbol,
        }
      : null;

  const consumerScanResult: Result<ConsumerScanResult, RefactoringError> =
    wasExported && !preserveReExport
      ? scanConsumerUpdates(managedProject, candidate, extensionStyle, buildRelativeModuleSpecifier)
      : ok({
          importUpdates: [],
          affectedConsumers: new Map<WorkspacePath, SourceFile>(),
          consumersDroppingSourceEdge: new Set<WorkspacePath>(),
        });
  if (!consumerScanResult.ok) {
    return consumerScanResult;
  }

  const edgeDelta = buildSimulatedEdgeChanges(
    managedProject,
    candidate,
    reExport,
    sourceStillReferencesSymbol,
    consumerScanResult.value,
  );
  const introducedCycle = detectIntroducedCycle({
    managedProject,
    addedEdges: edgeDelta.addedEdges,
    removedEdges: edgeDelta.removedEdges,
  });
  if (introducedCycle !== null) {
    return err({
      code: "CYCLE_INTRODUCED",
      message: `Moving '${candidate.indexedSymbol.name}' to '${candidate.targetPath}' introduces a static module dependency cycle.`,
      evidence: {
        symbolId: candidate.indexedSymbol.symbolId,
        file: candidate.targetPath,
        dependencyChain: introducedCycle,
      },
    });
  }

  return ok(
    assembleTransformPlan({
      managedProject,
      candidate,
      preserveReExport,
      sourceStillReferencesSymbol,
      extensionStyle,
      reExport,
      consumerScan: consumerScanResult.value,
    }),
  );
}
