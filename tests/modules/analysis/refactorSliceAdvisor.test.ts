import { describe, expect, it } from "vitest";
import { adviseRefactorSlice } from "../../../src/modules/analysis/domain/refactorSliceAdvisor.js";
import type {
  SliceCycleContext,
  SliceInternalEdge,
  SliceSymbolNode,
} from "../../../src/modules/analysis/domain/refactorSliceTypes.js";
import { formatSymbolId } from "../../../src/shared/symbolId.js";
import type { SymbolId, SymbolKind } from "../../../src/shared/symbolId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function sym(file: WorkspacePath, kind: SymbolKind, name: string): SymbolId {
  const res = formatSymbolId({ file, kind, name });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function makeNode(
  file: WorkspacePath,
  kind: SymbolKind,
  name: string,
  opts: Partial<Omit<SliceSymbolNode, "symbolId" | "name" | "kind">> = {},
): SliceSymbolNode {
  return {
    symbolId: sym(file, kind, name),
    name,
    kind,
    isExported: opts.isExported ?? true,
    isDefaultExport: opts.isDefaultExport ?? false,
    position: opts.position ?? { line: 1, column: 1 },
    effectiveLines: opts.effectiveLines ?? 30,
    maxComplexity: opts.maxComplexity ?? 4,
    hasMutableModuleState: opts.hasMutableModuleState ?? false,
    hasTopLevelSideEffect: opts.hasTopLevelSideEffect ?? false,
  };
}

describe("adviseRefactorSlice (pure domain)", () => {
  it("clusters cohesive exports with exclusive private helpers and flags shared helpers & mutable state bottlenecks", () => {
    const file = wp("src/billingMonolith.ts");
    const globalCache = makeNode(file, "variable", "globalOrderCache", {
      isExported: false,
      effectiveLines: 3,
      hasMutableModuleState: true,
    });
    const sharedFormat = makeNode(file, "function", "formatCurrency", {
      isExported: false,
      effectiveLines: 10,
    });
    const invoiceHelper = makeNode(file, "function", "computeInvoiceLines", {
      isExported: false,
      effectiveLines: 45,
    });
    const createInvoice = makeNode(file, "function", "createInvoice", {
      isExported: true,
      effectiveLines: 80,
      maxComplexity: 12,
    });
    const refundHelper = makeNode(file, "function", "validateRefundWindow", {
      isExported: false,
      effectiveLines: 25,
    });
    const issueRefund = makeNode(file, "function", "issueRefund", {
      isExported: true,
      effectiveLines: 55,
      maxComplexity: 8,
    });

    const edges: SliceInternalEdge[] = [
      { fromSymbolId: createInvoice.symbolId, toSymbolId: invoiceHelper.symbolId, kind: "value" },
      { fromSymbolId: createInvoice.symbolId, toSymbolId: sharedFormat.symbolId, kind: "value" },
      { fromSymbolId: createInvoice.symbolId, toSymbolId: globalCache.symbolId, kind: "value" },
      { fromSymbolId: issueRefund.symbolId, toSymbolId: refundHelper.symbolId, kind: "value" },
      { fromSymbolId: issueRefund.symbolId, toSymbolId: sharedFormat.symbolId, kind: "value" },
      { fromSymbolId: issueRefund.symbolId, toSymbolId: globalCache.symbolId, kind: "value" },
    ];

    const advice = adviseRefactorSlice({
      file,
      symbols: [globalCache, sharedFormat, invoiceHelper, createInvoice, refundHelper, issueRefund],
      internalEdges: edges,
      cycles: [],
    });

    expect(advice.cohesiveClusters).toHaveLength(2);
    expect(advice.cohesiveClusters[0]?.seedNames).toEqual(["createInvoice"]);
    expect(advice.cohesiveClusters[0]?.exclusivePrivateHelperNames).toEqual(["computeInvoiceLines"]);
    expect(advice.cohesiveClusters[0]?.estimatedLines).toBe(125);
    expect(advice.cohesiveClusters[0]?.rationale).toContain("mutable state");

    expect(advice.cohesiveClusters[1]?.seedNames).toEqual(["issueRefund"]);
    expect(advice.cohesiveClusters[1]?.exclusivePrivateHelperNames).toEqual(["validateRefundWindow"]);
    expect(advice.cohesiveClusters[1]?.estimatedLines).toBe(80);

    expect(advice.sharedStateBottlenecks).toHaveLength(2);
    expect(advice.sharedStateBottlenecks[0]?.bottleneckKind).toBe("mutable_module_state");
    expect(advice.sharedStateBottlenecks[0]?.name).toBe("globalOrderCache");
    expect(advice.sharedStateBottlenecks[0]?.dependentSymbolNames).toEqual([
      "createInvoice",
      "issueRefund",
    ]);
    expect(advice.sharedStateBottlenecks[1]?.bottleneckKind).toBe("shared_private_helper");
    expect(advice.sharedStateBottlenecks[1]?.name).toBe("formatCurrency");
  });

  it("prioritizes type-only edge over runtime edge when suggesting minimal cycle break cut", () => {
    const fileA = wp("src/orderService.ts");
    const fileB = wp("src/ledgerService.ts");
    const cycles: SliceCycleContext[] = [
      {
        cycleId: "cycle-1",
        files: [fileB, fileA],
        symbolEdges: [
          {
            fromFile: fileA,
            toFile: fileB,
            importedSymbols: ["recordEntry", "computeBalance", "LedgerSnapshot"],
            kind: "runtime",
          },
          {
            fromFile: fileB,
            toFile: fileA,
            importedSymbols: ["OrderRecord", "OrderStatus"],
            kind: "type-only",
          },
        ],
      },
    ];

    const advice = adviseRefactorSlice({
      file: fileA,
      symbols: [makeNode(fileA, "function", "submitOrder")],
      internalEdges: [],
      cycles,
    });

    expect(advice.cycleBreakHints).toHaveLength(1);
    expect(advice.cycleBreakHints[0]?.edgeKind).toBe("type-only");
    expect(advice.cycleBreakHints[0]?.minimalCutFrom).toBe(fileB);
    expect(advice.cycleBreakHints[0]?.minimalCutTo).toBe(fileA);
    expect(advice.cycleBreakHints[0]?.symbolsToExtract).toEqual(["OrderRecord", "OrderStatus"]);
    expect(advice.cycleBreakHints[0]?.suggestion).toContain("type/interface contract");
  });
});
