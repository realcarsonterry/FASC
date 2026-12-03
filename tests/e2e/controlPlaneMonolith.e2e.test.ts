import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { runCli } from "../../src/adapters/cli/runCli.js";
import { createApplication } from "../../src/composition/createApplication.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";

const tempDirs: string[] = [];

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function toCrlf(lines: readonly string[]): string {
  return `${lines.join("\r\n")}\r\n`;
}

function countWorktrees(repoDir: string): number {
  const out = runGit(repoDir, ["worktree", "list", "--porcelain"]);
  return out.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).length;
}

function buildGodOrderEngineSource(): string {
  const lines: string[] = [
    'import { computeBillingAdjustment } from "./billingCycle.ts";',
    "",
    "export interface FulfillmentLineItem {",
    "  readonly sku: string;",
    "  readonly unitPriceCents: number;",
    "  readonly quantity: number;",
    "  readonly weightGrams: number;",
    "  readonly category: \"electronics\" | \"books\" | \"apparel\" | \"grocery\";",
    "  readonly fragile?: boolean;",
    "}",
    "",
    "export interface FulfillmentOrderInput {",
    "  readonly orderId: string;",
    "  readonly customerTier: \"standard\" | \"silver\" | \"gold\" | \"platinum\";",
    "  readonly region: \"US\" | \"EU\" | \"APAC\" | \"DOMESTIC\";",
    "  readonly couponCode?: string;",
    "  readonly expressShipping: boolean;",
    "  readonly giftWrap: boolean;",
    "  readonly items: readonly FulfillmentLineItem[];",
    "}",
    "",
    "export interface FulfillmentReceipt {",
    "  readonly sequence: number;",
    "  readonly orderId: string;",
    "  readonly subtotalCents: number;",
    "  readonly discountCents: number;",
    "  readonly shippingCents: number;",
    "  readonly taxCents: number;",
    "  readonly billingAdjustmentCents: number;",
    "  readonly totalCents: number;",
    "  readonly loyaltyPoints: number;",
    "  readonly riskBand: \"low\" | \"medium\" | \"high\";",
    "}",
    "",
    "let globalSequenceCounter = 0;",
    "const globalMetricsRegistry: Record<string, number> = {};",
    "",
    "function recordGlobalMetric(key: string, delta: number): void {",
    "  globalMetricsRegistry[key] = (globalMetricsRegistry[key] ?? 0) + delta;",
    "}",
    "",
    "export function getGlobalMetricsSnapshot(): Readonly<Record<string, number>> {",
    "  return { ...globalMetricsRegistry, sequence: globalSequenceCounter };",
    "}",
    "",
    "export function resetGlobalMetricsForTest(): void {",
    "  globalSequenceCounter = 0;",
    "  for (const key of Object.keys(globalMetricsRegistry)) {",
    "    delete globalMetricsRegistry[key];",
    "  }",
    "}",
    "",
    "export function runLegacyFulfillmentPipeline(input: FulfillmentOrderInput): FulfillmentReceipt {",
    "  if (input.orderId.trim().length === 0) {",
    '    throw new Error("Order ID must not be empty");',
    "  }",
    "  if (input.items.length === 0) {",
    '    throw new Error("Order must contain at least one item");',
    "  }",
    "  globalSequenceCounter += 1;",
    "  const sequence = globalSequenceCounter;",
    "  let subtotalCents = 0;",
    "  let totalWeightGrams = 0;",
    "  let totalQuantity = 0;",
    "  let electronicsCents = 0;",
    "  let booksCents = 0;",
    "  let apparelCents = 0;",
    "  let groceryCents = 0;",
    "  let fragileCount = 0;",
    "  for (const item of input.items) {",
    "    if (item.quantity <= 0) {",
    '      throw new Error(`Invalid quantity for ${item.sku}`);',
    "    }",
    "    if (item.unitPriceCents < 0) {",
    '      throw new Error(`Invalid price for ${item.sku}`);',
    "    }",
    "    if (item.weightGrams < 0) {",
    '      throw new Error(`Invalid weight for ${item.sku}`);',
    "    }",
    "    const lineAmount = item.unitPriceCents * item.quantity;",
    "    const lineWeight = item.weightGrams * item.quantity;",
    "    subtotalCents += lineAmount;",
    "    totalWeightGrams += lineWeight;",
    "    totalQuantity += item.quantity;",
    "    if (item.fragile === true) {",
    "      fragileCount += item.quantity;",
    "    }",
    '    if (item.category === "electronics") {',
    "      electronicsCents += lineAmount;",
    '    } else if (item.category === "books") {',
    "      booksCents += lineAmount;",
    '    } else if (item.category === "apparel") {',
    "      apparelCents += lineAmount;",
    "    } else {",
    "      groceryCents += lineAmount;",
    "    }",
    "  }",
    "  let tierDiscountRate = 0;",
    '  if (input.customerTier === "platinum") {',
    "    tierDiscountRate = 0.15;",
    '  } else if (input.customerTier === "gold") {',
    "    tierDiscountRate = 0.1;",
    '  } else if (input.customerTier === "silver") {',
    "    tierDiscountRate = 0.05;",
    "  } else {",
    "    tierDiscountRate = 0;",
    "  }",
    "  let tierDiscountCents = Math.round(subtotalCents * tierDiscountRate);",
    "  let bulkDiscountCents = 0;",
    "  if (totalQuantity >= 20) {",
    "    bulkDiscountCents = Math.round(subtotalCents * 0.08);",
    "  } else if (totalQuantity >= 10) {",
    "    bulkDiscountCents = Math.round(subtotalCents * 0.04);",
    "  } else if (totalQuantity >= 5) {",
    "    bulkDiscountCents = Math.round(subtotalCents * 0.02);",
    "  }",
    "  let categoryPromoCents = 0;",
    "  if (booksCents >= 5000) {",
    "    categoryPromoCents += Math.round(booksCents * 0.05);",
    "  }",
    "  if (apparelCents >= 10000) {",
    "    categoryPromoCents += Math.round(apparelCents * 0.06);",
    "  }",
    "  if (electronicsCents >= 50000) {",
    "    categoryPromoCents += 1500;",
    "  }",
    "  if (groceryCents >= 8000) {",
    "    categoryPromoCents += 300;",
    "  }",
    "  let couponDiscountCents = 0;",
    "  const normalizedCoupon = input.couponCode?.trim().toUpperCase() ?? \"\";",
    '  if (normalizedCoupon === "SAVE10") {',
    "    couponDiscountCents = Math.round(subtotalCents * 0.1);",
    '  } else if (normalizedCoupon === "SAVE20") {',
    "    couponDiscountCents = Math.round(subtotalCents * 0.2);",
    '  } else if (normalizedCoupon === "FLAT500") {',
    "    couponDiscountCents = 500;",
    '  } else if (normalizedCoupon === "VIP1000") {',
    '    if (input.customerTier === "gold" || input.customerTier === "platinum") {',
    "      couponDiscountCents = 1000;",
    "    } else {",
    "      couponDiscountCents = 250;",
    "    }",
    "  }",
    "  const rawDiscountCents =",
    "    tierDiscountCents + bulkDiscountCents + categoryPromoCents + couponDiscountCents;",
    "  const maxDiscountCap = Math.round(subtotalCents * 0.35);",
    "  const discountCents = Math.min(rawDiscountCents, maxDiscountCap);",
    "  const discountedSubtotal = Math.max(0, subtotalCents - discountCents);",
    "  let baseShippingCents = 500;",
    '  if (input.region === "DOMESTIC") {',
    "    baseShippingCents = 400;",
    '  } else if (input.region === "US") {',
    "    baseShippingCents = 700;",
    '  } else if (input.region === "EU") {',
    "    baseShippingCents = 1100;",
    "  } else {",
    "    baseShippingCents = 1300;",
    "  }",
    "  let weightSurchargeCents = 0;",
    "  if (totalWeightGrams > 10000) {",
    "    weightSurchargeCents = 2200;",
    "  } else if (totalWeightGrams > 5000) {",
    "    weightSurchargeCents = 1200;",
    "  } else if (totalWeightGrams > 2000) {",
    "    weightSurchargeCents = 600;",
    "  } else if (totalWeightGrams > 500) {",
    "    weightSurchargeCents = 250;",
    "  }",
    "  let fragileHandlingCents = 0;",
    "  if (fragileCount > 0) {",
    "    fragileHandlingCents = fragileCount * 150;",
    "  }",
    "  let expressSurchargeCents = 0;",
    "  if (input.expressShipping) {",
    '    if (input.region === "DOMESTIC") {',
    "      expressSurchargeCents = 800;",
    "    } else {",
    "      expressSurchargeCents = 1800;",
    "    }",
    "  }",
    "  let giftWrapCents = 0;",
    "  if (input.giftWrap) {",
    "    giftWrapCents = totalQuantity * 100;",
    "  }",
    "  let shippingCents =",
    "    baseShippingCents +",
    "    weightSurchargeCents +",
    "    fragileHandlingCents +",
    "    expressSurchargeCents +",
    "    giftWrapCents;",
    '  if (input.customerTier === "platinum" && !input.expressShipping) {',
    "    shippingCents = Math.max(0, shippingCents - baseShippingCents);",
    "  }",
    "  if (discountedSubtotal >= 30000 && !input.expressShipping) {",
    "    shippingCents = Math.round(shippingCents * 0.5);",
    "  }",
    "  let taxRate = 0.08;",
    '  if (input.region === "DOMESTIC") {',
    "    taxRate = 0.06;",
    '  } else if (input.region === "US") {',
    "    taxRate = 0.085;",
    '  } else if (input.region === "EU") {',
    "    taxRate = 0.19;",
    "  } else {",
    "    taxRate = 0.1;",
    "  }",
    "  const taxableAmount = Math.max(0, discountedSubtotal - Math.round(groceryCents * 0.5));",
    "  const taxCents = Math.round(taxableAmount * taxRate);",
    "  const billingAdjustmentCents = computeBillingAdjustment(input, discountedSubtotal);",
    "  const totalCents = Math.max(",
    "    0,",
    "    discountedSubtotal + shippingCents + taxCents + billingAdjustmentCents,",
    "  );",
    "  let loyaltyMultiplier = 1;",
    '  if (input.customerTier === "platinum") {',
    "    loyaltyMultiplier = 3;",
    '  } else if (input.customerTier === "gold") {',
    "    loyaltyMultiplier = 2;",
    '  } else if (input.customerTier === "silver") {',
    "    loyaltyMultiplier = 1.5;",
    "  }",
    "  const baseLoyalty = Math.floor(discountedSubtotal / 100);",
    "  const loyaltyPoints = Math.round(baseLoyalty * loyaltyMultiplier);",
    "  let riskScore = 0;",
    "  if (totalCents >= 100000) {",
    "    riskScore += 3;",
    "  } else if (totalCents >= 40000) {",
    "    riskScore += 1;",
    "  }",
    "  if (electronicsCents >= 60000) {",
    "    riskScore += 2;",
    "  }",
    "  if (input.expressShipping && input.region !== \"DOMESTIC\") {",
    "    riskScore += 1;",
    "  }",
    "  if (discountCents > 15000) {",
    "    riskScore += 1;",
    "  }",
    '  let riskBand: "low" | "medium" | "high" = "low";',
    "  if (riskScore >= 4) {",
    '    riskBand = "high";',
    "  } else if (riskScore >= 2) {",
    '    riskBand = "medium";',
    "  }",
    '  recordGlobalMetric("ordersProcessed", 1);',
    '  recordGlobalMetric("revenueCents", totalCents);',
    "  return {",
    "    sequence,",
    "    orderId: input.orderId,",
    "    subtotalCents,",
    "    discountCents,",
    "    shippingCents,",
    "    taxCents,",
    "    billingAdjustmentCents,",
    "    totalCents,",
    "    loyaltyPoints,",
    "    riskBand,",
    "  };",
    "}",
    "",
    "export class LegacyLedgerManager {",
    "  private readonly entries: { readonly id: string; readonly cents: number }[] = [];",
    "  private readonly adjustments: number[] = [];",
    "  private readonly auditTrail: string[] = [];",
    "",
    "  recordOrder(id: string, cents: number): void {",
    "    this.entries.push({ id, cents });",
    "    this.auditTrail.push(`ORDER:${id}:${cents}`);",
    '    recordGlobalMetric("ledgerEntries", 1);',
    "  }",
    "",
    "  applyManualAdjustment(cents: number, reason: string): void {",
    "    this.adjustments.push(cents);",
    "    this.auditTrail.push(`ADJ:${cents}:${reason}`);",
    "  }",
    "",
    "  computeNetBalance(): number {",
    "    const entrySum = this.entries.reduce((sum, item) => sum + item.cents, 0);",
    "    const adjSum = this.adjustments.reduce((sum, item) => sum + item, 0);",
    "    return entrySum + adjSum;",
    "  }",
    "",
    "  getAuditLines(): readonly string[] {",
    "    return [...this.auditTrail];",
    "  }",
    "}",
  ];
  return toCrlf(lines);
}

function buildBillingCycleSource(): string {
  return toCrlf([
    'import type { FulfillmentOrderInput } from "@/orderEngine.ts";',
    "",
    "export function computeBillingAdjustment(",
    "  order: FulfillmentOrderInput,",
    "  discountedSubtotalCents: number,",
    "): number {",
    '  if (order.region === "EU" && discountedSubtotalCents >= 10000) {',
    "    return 250;",
    "  }",
    '  if (order.region === "APAC" && order.expressShipping) {',
    "    return 180;",
    "  }",
    "  return 0;",
    "}",
  ]);
}

function createFiveCategoryMonolithRepo(): {
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
} {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "refact-m14-e2e-"));
  tempDirs.push(outer);
  // Category 5: spaces + Chinese path
  const repoDir = path.join(outer, "业务 巨石 仓库");
  const managedTempRoot = path.join(outer, "sandbox-root");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "m14-control-plane-monolith",
        version: "1.0.0",
        type: "module",
        scripts: {
          test: "node --test tests/*.test.ts",
        },
      },
      null,
      2,
    ),
    "tsconfig.json": JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          baseUrl: ".",
          paths: {
            "@/*": ["src/*"],
          },
          strict: true,
          noEmit: true,
          allowImportingTsExtensions: true,
          verbatimModuleSyntax: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    "src/index.ts": [
      'export * from "./orderEngine.ts";',
      'export * from "./billingCycle.ts";',
      "",
    ].join("\n"),
    "src/orderEngine.ts": buildGodOrderEngineSource(),
    "src/billingCycle.ts": buildBillingCycleSource(),
  };

  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "M14 Monolith E2E"]);
  runGit(repoDir, ["config", "user.email", "m14@example.com"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial 5-category TS monolith"]);
  // Category 5: local commit.gpgsign=true with bogus gpg.program to verify non-interactive override
  runGit(repoDir, ["config", "commit.gpgsign", "true"]);
  runGit(repoDir, ["config", "gpg.program", "__nonexistent_gpg_program__"]);

  return {
    repoDir,
    managedTempRoot,
    initialSha: runGit(repoDir, ["rev-parse", "HEAD"]),
  };
}

function extractText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = (result.content ?? []) as readonly { readonly type: string; readonly text?: string }[];
  return content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text ?? "")
    .join("\n");
}

function parseToolJson<T>(result: Awaited<ReturnType<Client["callTool"]>>): T {
  return JSON.parse(extractText(result)) as T;
}

function buildCharacterizationTestContent(): string {
  return [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    "import {",
    "  LegacyLedgerManager,",
    "  computeBillingAdjustment,",
    "  getGlobalMetricsSnapshot,",
    "  resetGlobalMetricsForTest,",
    "  runLegacyFulfillmentPipeline,",
    '} from "../src/index.ts";',
    "",
    'test("characterization: runLegacyFulfillmentPipeline locks exact totals across tiers and regions", () => {',
    "  resetGlobalMetricsForTest();",
    "  const receipt = runLegacyFulfillmentPipeline({",
    '    orderId: "ORD-100",',
    '    customerTier: "gold",',
    '    region: "EU",',
    '    couponCode: "SAVE10",',
    "    expressShipping: false,",
    "    giftWrap: true,",
    "    items: [",
    '      { sku: "BK-1", unitPriceCents: 3000, quantity: 2, weightGrams: 400, category: "books" },',
    '      { sku: "EL-1", unitPriceCents: 12000, quantity: 1, weightGrams: 1800, category: "electronics", fragile: true },',
    "    ],",
    "  });",
    "  assert.equal(receipt.subtotalCents, 18000);",
    "  assert.equal(receipt.discountCents, 3900);",
    "  assert.equal(receipt.shippingCents, 2150);",
    "  assert.equal(receipt.taxCents, 2679);",
    "  assert.equal(receipt.billingAdjustmentCents, 250);",
    "  assert.equal(receipt.totalCents, 19179);",
    "  assert.equal(receipt.loyaltyPoints, 282);",
    '  assert.equal(receipt.riskBand, "low");',
    "  assert.equal(getGlobalMetricsSnapshot().ordersProcessed, 1);",
    "});",
    "",
    'test("characterization: LegacyLedgerManager & computeBillingAdjustment maintain invariants", () => {',
    "  const ledger = new LegacyLedgerManager();",
    '  ledger.recordOrder("ORD-100", 19179);',
    '  ledger.applyManualAdjustment(-179, "rounding");',
    "  assert.equal(ledger.computeNetBalance(), 19000);",
    '  assert.deepEqual(ledger.getAuditLines(), ["ORDER:ORD-100:19179", "ADJ:-179:rounding"]);',
    "  const adj = computeBillingAdjustment(",
    "    {",
    '      orderId: "ORD-200",',
    '      customerTier: "standard",',
    '      region: "APAC",',
    "      expressShipping: true,",
    "      giftWrap: false,",
    "      items: [],",
    "    },",
    "    5000,",
    "  );",
    "  assert.equal(adj, 180);",
    "});",
    "",
  ].join("\n");
}

function buildPricingModuleContent(): string {
  return [
    "export interface PricingLineItem {",
    "  readonly sku: string;",
    "  readonly unitPriceCents: number;",
    "  readonly quantity: number;",
    "  readonly weightGrams: number;",
    '  readonly category: "electronics" | "books" | "apparel" | "grocery";',
    "  readonly fragile?: boolean;",
    "}",
    "",
    "export interface PricingOrderInput {",
    "  readonly orderId: string;",
    '  readonly customerTier: "standard" | "silver" | "gold" | "platinum";',
    '  readonly region: "US" | "EU" | "APAC" | "DOMESTIC";',
    "  readonly couponCode?: string;",
    "  readonly expressShipping: boolean;",
    "  readonly giftWrap: boolean;",
    "  readonly items: readonly PricingLineItem[];",
    "}",
    "",
    "export interface AggregatedOrderItems {",
    "  readonly subtotalCents: number;",
    "  readonly totalWeightGrams: number;",
    "  readonly totalQuantity: number;",
    "  readonly electronicsCents: number;",
    "  readonly booksCents: number;",
    "  readonly apparelCents: number;",
    "  readonly groceryCents: number;",
    "  readonly fragileCount: number;",
    "}",
    "",
    "const TIER_DISCOUNT_RATES = { standard: 0, silver: 0.05, gold: 0.1, platinum: 0.15 } as const;",
    "const REGION_BASE_SHIPPING = { DOMESTIC: 400, US: 700, EU: 1100, APAC: 1300 } as const;",
    "const REGION_TAX_RATES = { DOMESTIC: 0.06, US: 0.085, EU: 0.19, APAC: 0.1 } as const;",
    "const LOYALTY_MULTIPLIERS = { standard: 1, silver: 1.5, gold: 2, platinum: 3 } as const;",
    "",
    "export function aggregateOrderItems(items: readonly PricingLineItem[]): AggregatedOrderItems {",
    "  let subtotalCents = 0;",
    "  let totalWeightGrams = 0;",
    "  let totalQuantity = 0;",
    "  let electronicsCents = 0;",
    "  let booksCents = 0;",
    "  let apparelCents = 0;",
    "  let groceryCents = 0;",
    "  let fragileCount = 0;",
    "  for (const item of items) {",
    '    if (item.quantity <= 0) throw new Error(`Invalid quantity for ${item.sku}`);',
    '    if (item.unitPriceCents < 0) throw new Error(`Invalid price for ${item.sku}`);',
    '    if (item.weightGrams < 0) throw new Error(`Invalid weight for ${item.sku}`);',
    "    const lineAmount = item.unitPriceCents * item.quantity;",
    "    subtotalCents += lineAmount;",
    "    totalWeightGrams += item.weightGrams * item.quantity;",
    "    totalQuantity += item.quantity;",
    "    if (item.fragile === true) fragileCount += item.quantity;",
    '    if (item.category === "electronics") electronicsCents += lineAmount;',
    '    else if (item.category === "books") booksCents += lineAmount;',
    '    else if (item.category === "apparel") apparelCents += lineAmount;',
    "    else groceryCents += lineAmount;",
    "  }",
    "  return { subtotalCents, totalWeightGrams, totalQuantity, electronicsCents, booksCents, apparelCents, groceryCents, fragileCount };",
    "}",
    "",
    "function computeCouponDiscount(input: PricingOrderInput, subtotalCents: number): number {",
    '  const code = input.couponCode?.trim().toUpperCase() ?? "";',
    '  if (code === "SAVE10") return Math.round(subtotalCents * 0.1);',
    '  if (code === "SAVE20") return Math.round(subtotalCents * 0.2);',
    '  if (code === "FLAT500") return 500;',
    '  if (code === "VIP1000") {',
    '    return input.customerTier === "gold" || input.customerTier === "platinum" ? 1000 : 250;',
    "  }",
    "  return 0;",
    "}",
    "",
    "export function computeTotalDiscount(input: PricingOrderInput, agg: AggregatedOrderItems): number {",
    "  const tierDiscount = Math.round(agg.subtotalCents * TIER_DISCOUNT_RATES[input.customerTier]);",
    "  const bulkRate = agg.totalQuantity >= 20 ? 0.08 : agg.totalQuantity >= 10 ? 0.04 : agg.totalQuantity >= 5 ? 0.02 : 0;",
    "  const bulkDiscount = Math.round(agg.subtotalCents * bulkRate);",
    "  const categoryPromo =",
    "    (agg.booksCents >= 5000 ? Math.round(agg.booksCents * 0.05) : 0) +",
    "    (agg.apparelCents >= 10000 ? Math.round(agg.apparelCents * 0.06) : 0) +",
    "    (agg.electronicsCents >= 50000 ? 1500 : 0) +",
    "    (agg.groceryCents >= 8000 ? 300 : 0);",
    "  const coupon = computeCouponDiscount(input, agg.subtotalCents);",
    "  return Math.min(tierDiscount + bulkDiscount + categoryPromo + coupon, Math.round(agg.subtotalCents * 0.35));",
    "}",
    "",
    "export function computeShippingCost(",
    "  input: PricingOrderInput,",
    "  agg: AggregatedOrderItems,",
    "  discountedSubtotal: number,",
    "): number {",
    "  const base = REGION_BASE_SHIPPING[input.region];",
    "  const weight =",
    "    agg.totalWeightGrams > 10000 ? 2200 : agg.totalWeightGrams > 5000 ? 1200 : agg.totalWeightGrams > 2000 ? 600 : agg.totalWeightGrams > 500 ? 250 : 0;",
    '  const express = input.expressShipping ? (input.region === "DOMESTIC" ? 800 : 1800) : 0;',
    "  let shipping = base + weight + agg.fragileCount * 150 + express + (input.giftWrap ? agg.totalQuantity * 100 : 0);",
    '  if (input.customerTier === "platinum" && !input.expressShipping) shipping = Math.max(0, shipping - base);',
    "  if (discountedSubtotal >= 30000 && !input.expressShipping) shipping = Math.round(shipping * 0.5);",
    "  return shipping;",
    "}",
    "",
    "export function computeTaxAndLoyalty(",
    "  input: PricingOrderInput,",
    "  agg: AggregatedOrderItems,",
    "  discountedSubtotal: number,",
    "): { readonly taxCents: number; readonly loyaltyPoints: number } {",
    "  const taxable = Math.max(0, discountedSubtotal - Math.round(agg.groceryCents * 0.5));",
    "  const taxCents = Math.round(taxable * REGION_TAX_RATES[input.region]);",
    "  const loyaltyPoints = Math.round(Math.floor(discountedSubtotal / 100) * LOYALTY_MULTIPLIERS[input.customerTier]);",
    "  return { taxCents, loyaltyPoints };",
    "}",
    "",
    "export function classifyOrderRisk(",
    "  input: PricingOrderInput,",
    "  agg: AggregatedOrderItems,",
    "  totalCents: number,",
    "  discountCents: number,",
    '): "low" | "medium" | "high" {',
    "  let score = totalCents >= 100000 ? 3 : totalCents >= 40000 ? 1 : 0;",
    "  if (agg.electronicsCents >= 60000) score += 2;",
    '  if (input.expressShipping && input.region !== "DOMESTIC") score += 1;',
    "  if (discountCents > 15000) score += 1;",
    '  return score >= 4 ? "high" : score >= 2 ? "medium" : "low";',
    "}",
    "",
  ].join("\n");
}

function buildLedgerCollaboratorContent(): string {
  return [
    "export interface LedgerEntryRecord {",
    "  readonly id: string;",
    "  readonly cents: number;",
    "}",
    "",
    "export function formatOrderAuditLine(id: string, cents: number): string {",
    "  return `ORDER:${id}:${cents}`;",
    "}",
    "",
    "export function formatAdjustmentAuditLine(cents: number, reason: string): string {",
    "  return `ADJ:${cents}:${reason}`;",
    "}",
    "",
    "export function computeLedgerNetBalance(",
    "  entries: readonly LedgerEntryRecord[],",
    "  adjustments: readonly number[],",
    "): number {",
    "  const entrySum = entries.reduce((sum, item) => sum + item.cents, 0);",
    "  const adjSum = adjustments.reduce((sum, item) => sum + item, 0);",
    "  return entrySum + adjSum;",
    "}",
    "",
  ].join("\n");
}

function buildRefactoredOrderEngineStepA(): string {
  return [
    'import { computeBillingAdjustment } from "./billingCycle.ts";',
    "import {",
    "  aggregateOrderItems,",
    "  classifyOrderRisk,",
    "  computeShippingCost,",
    "  computeTaxAndLoyalty,",
    "  computeTotalDiscount,",
    '} from "./fulfillmentPricing.ts";',
    "import {",
    "  computeLedgerNetBalance,",
    "  formatAdjustmentAuditLine,",
    "  formatOrderAuditLine,",
    '} from "./ledgerAuditCollaborator.ts";',
    "",
    "export interface FulfillmentLineItem {",
    "  readonly sku: string;",
    "  readonly unitPriceCents: number;",
    "  readonly quantity: number;",
    "  readonly weightGrams: number;",
    '  readonly category: "electronics" | "books" | "apparel" | "grocery";',
    "  readonly fragile?: boolean;",
    "}",
    "",
    "export interface FulfillmentOrderInput {",
    "  readonly orderId: string;",
    '  readonly customerTier: "standard" | "silver" | "gold" | "platinum";',
    '  readonly region: "US" | "EU" | "APAC" | "DOMESTIC";',
    "  readonly couponCode?: string;",
    "  readonly expressShipping: boolean;",
    "  readonly giftWrap: boolean;",
    "  readonly items: readonly FulfillmentLineItem[];",
    "}",
    "",
    "export interface FulfillmentReceipt {",
    "  readonly sequence: number;",
    "  readonly orderId: string;",
    "  readonly subtotalCents: number;",
    "  readonly discountCents: number;",
    "  readonly shippingCents: number;",
    "  readonly taxCents: number;",
    "  readonly billingAdjustmentCents: number;",
    "  readonly totalCents: number;",
    "  readonly loyaltyPoints: number;",
    '  readonly riskBand: "low" | "medium" | "high";',
    "}",
    "",
    "let globalSequenceCounter = 0;",
    "const globalMetricsRegistry: Record<string, number> = {};",
    "",
    "function recordGlobalMetric(key: string, delta: number): void {",
    "  globalMetricsRegistry[key] = (globalMetricsRegistry[key] ?? 0) + delta;",
    "}",
    "",
    "export function getGlobalMetricsSnapshot(): Readonly<Record<string, number>> {",
    "  return { ...globalMetricsRegistry, sequence: globalSequenceCounter };",
    "}",
    "",
    "export function resetGlobalMetricsForTest(): void {",
    "  globalSequenceCounter = 0;",
    "  for (const key of Object.keys(globalMetricsRegistry)) {",
    "    delete globalMetricsRegistry[key];",
    "  }",
    "}",
    "",
    "export function runLegacyFulfillmentPipeline(input: FulfillmentOrderInput): FulfillmentReceipt {",
    '  if (input.orderId.trim().length === 0) throw new Error("Order ID must not be empty");',
    '  if (input.items.length === 0) throw new Error("Order must contain at least one item");',
    "  globalSequenceCounter += 1;",
    "  const agg = aggregateOrderItems(input.items);",
    "  const discountCents = computeTotalDiscount(input, agg);",
    "  const discountedSubtotal = Math.max(0, agg.subtotalCents - discountCents);",
    "  const shippingCents = computeShippingCost(input, agg, discountedSubtotal);",
    "  const { taxCents, loyaltyPoints } = computeTaxAndLoyalty(input, agg, discountedSubtotal);",
    "  const billingAdjustmentCents = computeBillingAdjustment(input, discountedSubtotal);",
    "  const totalCents = Math.max(0, discountedSubtotal + shippingCents + taxCents + billingAdjustmentCents);",
    "  const riskBand = classifyOrderRisk(input, agg, totalCents, discountCents);",
    '  recordGlobalMetric("ordersProcessed", 1);',
    '  recordGlobalMetric("revenueCents", totalCents);',
    "  return {",
    "    sequence: globalSequenceCounter,",
    "    orderId: input.orderId,",
    "    subtotalCents: agg.subtotalCents,",
    "    discountCents,",
    "    shippingCents,",
    "    taxCents,",
    "    billingAdjustmentCents,",
    "    totalCents,",
    "    loyaltyPoints,",
    "    riskBand,",
    "  };",
    "}",
    "",
    "export class LegacyLedgerManager {",
    "  private readonly entries: { readonly id: string; readonly cents: number }[] = [];",
    "  private readonly adjustments: number[] = [];",
    "  private readonly auditTrail: string[] = [];",
    "",
    "  recordOrder(id: string, cents: number): void {",
    "    this.entries.push({ id, cents });",
    "    this.auditTrail.push(formatOrderAuditLine(id, cents));",
    '    recordGlobalMetric("ledgerEntries", 1);',
    "  }",
    "",
    "  applyManualAdjustment(cents: number, reason: string): void {",
    "    this.adjustments.push(cents);",
    "    this.auditTrail.push(formatAdjustmentAuditLine(cents, reason));",
    "  }",
    "",
    "  computeNetBalance(): number {",
    "    return computeLedgerNetBalance(this.entries, this.adjustments);",
    "  }",
    "",
    "  getAuditLines(): readonly string[] {",
    "    return [...this.auditTrail];",
    "  }",
    "}",
    "",
  ].join("\n");
}

function buildContractsContent(): string {
  return [
    "export interface FulfillmentLineItem {",
    "  readonly sku: string;",
    "  readonly unitPriceCents: number;",
    "  readonly quantity: number;",
    "  readonly weightGrams: number;",
    '  readonly category: "electronics" | "books" | "apparel" | "grocery";',
    "  readonly fragile?: boolean;",
    "}",
    "",
    "export interface FulfillmentOrderInput {",
    "  readonly orderId: string;",
    '  readonly customerTier: "standard" | "silver" | "gold" | "platinum";',
    '  readonly region: "US" | "EU" | "APAC" | "DOMESTIC";',
    "  readonly couponCode?: string;",
    "  readonly expressShipping: boolean;",
    "  readonly giftWrap: boolean;",
    "  readonly items: readonly FulfillmentLineItem[];",
    "}",
    "",
  ].join("\n");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("M14 Control Plane End-to-End Acceptance (5-category complex TS monolith)", () => {
  it("runs full SOP closed loop: plan workOrders -> slice -> lock_behavior -> 3 negative gate rollbacks -> 2 clean reshape commits (0 cycles, reduced complexity, CRLF preserved)", async () => {
    const { repoDir, managedTempRoot, initialSha } = createFiveCategoryMonolithRepo();
    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const serverHandle = createMcpServerInstance(app);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "m14-monolith-e2e", version: "1.0.0" });
    await Promise.all([serverHandle.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // === PHASE 1: Discovery & Work Orders ===
      const planRaw = await client.callTool({
        name: "generate_refactor_plan",
        arguments: { workspacePath: repoDir },
      });
      expect(planRaw.isError).not.toBe(true);
      const plan = parseToolJson<{
        readonly dependencyGraphSummary: { readonly cycleCount: number };
        readonly plan: {
          readonly workOrders: readonly {
            readonly orderId: string;
            readonly priority: number;
            readonly recommendedMode: string;
            readonly recommendedIntent: string;
            readonly targetFiles: readonly string[];
            readonly relatedTestFiles: readonly string[];
            readonly prerequisites: readonly string[];
          }[];
        };
      }>(planRaw);

      expect(plan.dependencyGraphSummary.cycleCount).toBe(1);
      const lockOrder = plan.plan.workOrders.find(
        (wo) => wo.recommendedMode === "lock_behavior" && wo.targetFiles.includes("src/orderEngine.ts"),
      );
      const breakCycleOrder = plan.plan.workOrders.find(
        (wo) => wo.recommendedIntent === "break_cycle",
      );
      expect(lockOrder).toBeDefined();
      expect(breakCycleOrder).toBeDefined();
      expect(lockOrder!.priority).toBeLessThan(breakCycleOrder!.priority);
      expect(breakCycleOrder!.prerequisites).toContain(lockOrder!.orderId);

      // Surgical slice on src/orderEngine.ts
      const sliceRaw = await client.callTool({
        name: "get_refactor_slice",
        arguments: { workspacePath: repoDir, file: "src/orderEngine.ts" },
      });
      expect(sliceRaw.isError).not.toBe(true);
      const sliceText = extractText(sliceRaw);
      expect(sliceText).not.toContain(repoDir);
      expect(sliceText).not.toContain(repoDir.replaceAll("\\", "/"));
      expect(sliceText).not.toContain("tierDiscountRate = 0.15"); // no raw source block leak

      const sliceBefore = parseToolJson<{
        readonly slice: {
          readonly complexity: {
            readonly effectiveLines: number;
            readonly maxFunctionLines: number;
            readonly maxCyclomaticComplexity: number;
          };
          readonly advice: {
            readonly cohesiveClusters: readonly { readonly seedNames: readonly string[] }[];
            readonly sharedStateBottlenecks: readonly { readonly name: string; readonly bottleneckKind: string }[];
            readonly cycleBreakHints: readonly { readonly edgeKind: string; readonly symbolsToExtract: readonly string[] }[];
          };
          readonly externalConsumers: {
            readonly items: readonly { readonly file: string; readonly importModes: readonly string[] }[];
          };
          readonly tsconfigSummary: {
            readonly baseUrl: string | null;
            readonly paths: Readonly<Record<string, readonly string[]>>;
          };
          readonly relatedTestFiles: readonly string[];
        };
      }>(sliceRaw).slice;

      expect(sliceBefore.complexity.maxFunctionLines).toBeGreaterThanOrEqual(200);
      expect(sliceBefore.advice.cohesiveClusters.length).toBeGreaterThanOrEqual(1);
      const mutableNames = sliceBefore.advice.sharedStateBottlenecks
        .filter((b) => b.bottleneckKind === "mutable_module_state")
        .map((b) => b.name);
      expect(mutableNames).toContain("globalSequenceCounter");
      expect(mutableNames).toContain("globalMetricsRegistry");
      expect(sliceBefore.tsconfigSummary.baseUrl).toBe(".");
      expect(sliceBefore.tsconfigSummary.paths).toEqual({ "@/*": ["src/*"] });
      expect(
        sliceBefore.externalConsumers.items.some(
          (c) => c.file === "src/index.ts" && c.importModes.includes("export_star"),
        ),
      ).toBe(true);
      expect(sliceBefore.advice.cycleBreakHints).toHaveLength(1);
      expect(sliceBefore.advice.cycleBreakHints[0]?.edgeKind).toBe("type-only");
      expect(sliceBefore.advice.cycleBreakHints[0]?.symbolsToExtract).toContain("FulfillmentOrderInput");
      expect(sliceBefore.relatedTestFiles).toEqual([]);

      // === PHASE 2: Lock Behavior First ===
      const engineAbs = path.join(repoDir, "src/orderEngine.ts");
      const engineRawInitial = fs.readFileSync(engineAbs, "utf8");
      const engineFpInitial = computeContentFingerprint(engineRawInitial);

      // Negative: lock_behavior editing business source code -> LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN
      const badLockRaw = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "lock_behavior",
          intent: "add_characterization_tests",
          allowProjectTestExecution: true,
          operations: [
            {
              kind: "edit_hunks",
              path: "src/orderEngine.ts",
              expectedBeforeFingerprint: engineFpInitial,
              hunks: [
                {
                  oldText: "let globalSequenceCounter = 0;",
                  newText: "let globalSequenceCounter = 1;",
                },
              ],
            },
          ],
        },
      });
      expect(badLockRaw.isError).toBe(true);
      const badLock = parseToolJson<{ readonly reason: { readonly code: string } }>(badLockRaw);
      expect(badLock.reason.code).toBe("LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN");
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(fs.readFileSync(engineAbs, "utf8")).toBe(engineRawInitial);

      // Positive: commit characterization tests (commit #1)
      const lockCommitRaw = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "lock_behavior",
          intent: "add_characterization_tests",
          allowProjectTestExecution: true,
          commitMessage: "test: lock legacy fulfillment and ledger behavior",
          operations: [
            {
              kind: "create",
              path: "tests/characterization.test.ts",
              content: buildCharacterizationTestContent(),
            },
          ],
        },
      });
      expect(lockCommitRaw.isError).not.toBe(true);
      const lockCommit = parseToolJson<{
        readonly status: string;
        readonly mergedCommitSha: string;
      }>(lockCommitRaw);
      expect(lockCommit.status).toBe("committed");
      expect(countWorktrees(repoDir)).toBe(1);

      // Verify slice now discovers tests/characterization.test.ts
      const sliceAfterLock = parseToolJson<{
        readonly cached: boolean;
        readonly slice: { readonly relatedTestFiles: readonly string[] };
      }>(
        await client.callTool({
          name: "get_refactor_slice",
          arguments: { workspacePath: repoDir, file: "src/orderEngine.ts" },
        }),
      );
      expect(sliceAfterLock.cached).toBe(false);
      expect(sliceAfterLock.slice.relatedTestFiles).toEqual(["tests/characterization.test.ts"]);

      // === PHASE 3: 3 Negative Safety-Net Rollbacks ===
      const headAfterLock = runGit(repoDir, ["rev-parse", "HEAD"]);
      const billingAbs = path.join(repoDir, "src/billingCycle.ts");
      const billingRawBefore = fs.readFileSync(billingAbs, "utf8");
      const billingFpBefore = computeContentFingerprint(billingRawBefore);

      // 3a) Anti-cheat: inject `as unknown as any` + `@ts-ignore` -> ArchitectureFitnessGate rollback + actionableFeedback
      const cheatRaw = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "general_refactor",
          allowProjectTestExecution: true,
          operations: [
            {
              kind: "edit_hunks",
              path: "src/orderEngine.ts",
              expectedBeforeFingerprint: engineFpInitial,
              hunks: [
                {
                  oldText: "  const sequence = globalSequenceCounter;",
                  newText:
                    "  // @ts-ignore suppress\n  const sequence = (globalSequenceCounter as unknown as any) as number;",
                },
              ],
            },
          ],
        },
      });
      expect(cheatRaw.isError).toBe(true);
      const cheat = parseToolJson<{
        readonly status: string;
        readonly gateReport: {
          readonly gates: readonly { readonly gateId: string; readonly status: string; readonly reasonCode: string }[];
          readonly actionableFeedback: readonly { readonly gateId: string; readonly code: string; readonly file: string | null }[];
        };
      }>(cheatRaw);
      expect(cheat.status).toBe("rolled_back");
      const fitnessGate = cheat.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
      expect(fitnessGate?.status).toBe("failed");
      expect(fitnessGate?.reasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");
      expect(
        cheat.gateReport.actionableFeedback.some(
          (item) =>
            item.gateId === "architecture_fitness" &&
            item.code === "ANTI_CHEAT_ESCAPE_HATCH_ADDED" &&
            item.file === "src/orderEngine.ts",
        ),
      ).toBe(true);
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headAfterLock);
      expect(fs.readFileSync(engineAbs, "utf8")).toBe(engineRawInitial);
      expect(countWorktrees(repoDir)).toBe(1);

      // 3b) Public API break: rename exported computeBillingAdjustment -> PublicApiGate rollback
      const apiBreakRaw = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "general_refactor",
          allowProjectTestExecution: true,
          operations: [
            {
              kind: "edit_hunks",
              path: "src/billingCycle.ts",
              expectedBeforeFingerprint: billingFpBefore,
              hunks: [
                {
                  oldText: "export function computeBillingAdjustment(",
                  newText: "export function computeBillingAdjustmentRenamed(",
                },
              ],
            },
            {
              kind: "edit_hunks",
              path: "src/orderEngine.ts",
              expectedBeforeFingerprint: engineFpInitial,
              hunks: [
                {
                  oldText: 'import { computeBillingAdjustment } from "./billingCycle.ts";',
                  newText: 'import { computeBillingAdjustmentRenamed } from "./billingCycle.ts";',
                },
                {
                  oldText: "  const billingAdjustmentCents = computeBillingAdjustment(input, discountedSubtotal);",
                  newText:
                    "  const billingAdjustmentCents = computeBillingAdjustmentRenamed(input, discountedSubtotal);",
                },
              ],
            },
          ],
        },
      });
      expect(apiBreakRaw.isError).toBe(true);
      const apiBreak = parseToolJson<{
        readonly status: string;
        readonly gateReport: {
          readonly gates: readonly { readonly gateId: string; readonly status: string }[];
        };
      }>(apiBreakRaw);
      expect(apiBreak.status).toBe("rolled_back");
      expect(apiBreak.gateReport.gates.find((g) => g.gateId === "public_api")?.status).toBe("failed");
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headAfterLock);
      expect(fs.readFileSync(billingAbs, "utf8")).toBe(billingRawBefore);
      expect(countWorktrees(repoDir)).toBe(1);

      // 3c) Behavioral regression: break gold tier discount rate -> ProjectTestGate rollback
      const testBreakRaw = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "general_refactor",
          allowProjectTestExecution: true,
          operations: [
            {
              kind: "edit_hunks",
              path: "src/orderEngine.ts",
              expectedBeforeFingerprint: engineFpInitial,
              hunks: [
                {
                  oldText: '  } else if (input.customerTier === "gold") {\n    tierDiscountRate = 0.1;',
                  newText: '  } else if (input.customerTier === "gold") {\n    tierDiscountRate = 0.25;',
                },
              ],
            },
          ],
        },
      });
      expect(testBreakRaw.isError).toBe(true);
      const testBreak = parseToolJson<{
        readonly status: string;
        readonly gateReport: {
          readonly gates: readonly { readonly gateId: string; readonly status: string }[];
        };
      }>(testBreakRaw);
      expect(testBreak.status).toBe("rolled_back");
      expect(testBreak.gateReport.gates.find((g) => g.gateId === "project_tests")?.status).toBe("failed");
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headAfterLock);
      expect(fs.readFileSync(engineAbs, "utf8")).toBe(engineRawInitial);
      expect(countWorktrees(repoDir)).toBe(1);

      // === PHASE 4: Clean Reshaping Positive Commits ===
      // Step A (commit #2): decompose 200+ line god function + extract LedgerAuditCollaborator
      const stepARaw = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "split_module",
          allowProjectTestExecution: true,
          commitMessage: "refactor: extract fulfillment pricing and ledger audit collaborator",
          operations: [
            {
              kind: "create",
              path: "src/fulfillmentPricing.ts",
              content: buildPricingModuleContent(),
            },
            {
              kind: "create",
              path: "src/ledgerAuditCollaborator.ts",
              content: buildLedgerCollaboratorContent(),
            },
            {
              kind: "replace_full",
              path: "src/orderEngine.ts",
              expectedBeforeFingerprint: engineFpInitial,
              content: buildRefactoredOrderEngineStepA(),
            },
          ],
        },
      });
      expect(stepARaw.isError, extractText(stepARaw)).not.toBe(true);
      const stepA = parseToolJson<{ readonly status: string }>(stepARaw);
      expect(stepA.status).toBe("committed");
      expect(countWorktrees(repoDir)).toBe(1);

      // Step B (commit #3): break_cycle by extracting FulfillmentOrderInput & FulfillmentLineItem to src/orderContracts.ts
      const engineRawAfterA = fs.readFileSync(engineAbs, "utf8");
      const engineFpAfterA = computeContentFingerprint(engineRawAfterA);

      const stepBRaw = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "break_cycle",
          allowProjectTestExecution: true,
          commitMessage: "refactor: extract shared order contracts to eliminate static cycle",
          operations: [
            {
              kind: "create",
              path: "src/orderContracts.ts",
              content: buildContractsContent(),
            },
            {
              kind: "edit_hunks",
              path: "src/billingCycle.ts",
              expectedBeforeFingerprint: billingFpBefore,
              hunks: [
                {
                  oldText: 'import type { FulfillmentOrderInput } from "@/orderEngine.ts";',
                  newText: 'import type { FulfillmentOrderInput } from "@/orderContracts.ts";',
                },
              ],
            },
            {
              kind: "edit_hunks",
              path: "src/orderEngine.ts",
              expectedBeforeFingerprint: engineFpAfterA,
              hunks: [
                {
                  oldText: [
                    "export interface FulfillmentLineItem {",
                    "  readonly sku: string;",
                    "  readonly unitPriceCents: number;",
                    "  readonly quantity: number;",
                    "  readonly weightGrams: number;",
                    '  readonly category: "electronics" | "books" | "apparel" | "grocery";',
                    "  readonly fragile?: boolean;",
                    "}",
                    "",
                    "export interface FulfillmentOrderInput {",
                    "  readonly orderId: string;",
                    '  readonly customerTier: "standard" | "silver" | "gold" | "platinum";',
                    '  readonly region: "US" | "EU" | "APAC" | "DOMESTIC";',
                    "  readonly couponCode?: string;",
                    "  readonly expressShipping: boolean;",
                    "  readonly giftWrap: boolean;",
                    "  readonly items: readonly FulfillmentLineItem[];",
                    "}",
                  ].join("\n"),
                  newText: [
                    'import type { FulfillmentOrderInput } from "./orderContracts.ts";',
                    'export type { FulfillmentLineItem, FulfillmentOrderInput } from "./orderContracts.ts";',
                  ].join("\n"),
                },
              ],
            },
          ],
        },
      });
      expect(stepBRaw.isError, extractText(stepBRaw)).not.toBe(true);
      const stepB = parseToolJson<{ readonly status: string }>(stepBRaw);
      expect(stepB.status).toBe("committed");
      expect(countWorktrees(repoDir)).toBe(1);

      // === Final Re-inspection ===
      const finalPlan = parseToolJson<{
        readonly dependencyGraphSummary: { readonly cycleCount: number };
      }>(
        await client.callTool({
          name: "generate_refactor_plan",
          arguments: { workspacePath: repoDir },
        }),
      );
      expect(finalPlan.dependencyGraphSummary.cycleCount).toBe(0);

      const sliceAfter = parseToolJson<{
        readonly slice: {
          readonly complexity: {
            readonly effectiveLines: number;
            readonly maxFunctionLines: number;
            readonly maxCyclomaticComplexity: number;
          };
          readonly advice: { readonly cycleBreakHints: readonly unknown[] };
        };
      }>(
        await client.callTool({
          name: "get_refactor_slice",
          arguments: { workspacePath: repoDir, file: "src/orderEngine.ts" },
        }),
      ).slice;

      expect(sliceAfter.advice.cycleBreakHints).toHaveLength(0);
      expect(sliceAfter.complexity.effectiveLines).toBeLessThan(sliceBefore.complexity.effectiveLines);
      expect(sliceAfter.complexity.maxFunctionLines).toBeLessThan(sliceBefore.complexity.maxFunctionLines);
      expect(sliceAfter.complexity.maxCyclomaticComplexity).toBeLessThan(
        sliceBefore.complexity.maxCyclomaticComplexity,
      );

      // CRLF strictly preserved on modified CRLF files
      const finalEngineDisk = fs.readFileSync(engineAbs, "utf8");
      const finalBillingDisk = fs.readFileSync(billingAbs, "utf8");
      expect(finalEngineDisk).toContain("\r\n");
      expect(finalEngineDisk).not.toMatch(/(?<!\r)\n/);
      expect(finalBillingDisk).toContain("\r\n");
      expect(finalBillingDisk).not.toMatch(/(?<!\r)\n/);

      // Initial + 3 clean commits (lock_behavior + Step A + Step B)
      expect(Number(runGit(repoDir, ["rev-list", "--count", "HEAD"]))).toBe(4);
      expect(countWorktrees(repoDir)).toBe(1);

      // Also verify CLI `slice` and upgraded `plan` text output on the reshaped repo
      let cliStdout = "";
      let cliStderr = "";
      const io = {
        writeStdout: (t: string) => {
          cliStdout += t;
        },
        writeStderr: (t: string) => {
          cliStderr += t;
        },
      };
      const sliceCode = await runCli(
        ["node", "refact-mcp", "slice", repoDir, "--file", "src/orderEngine.ts"],
        app,
        io,
      );
      expect(sliceCode).toBe(0);
      expect(cliStderr).toBe("");
      expect(cliStdout).toContain("Slice File: src/orderEngine.ts");
      expect(cliStdout).toContain("tests/characterization.test.ts");

      cliStdout = "";
      const planCode = await runCli(["node", "refact-mcp", "plan", repoDir], app, io);
      expect(planCode).toBe(0);
      expect(cliStdout).toContain("Executable Work Orders");
    } finally {
      await client.close();
      await serverHandle.shutdown();
    }
  }, 120_000);
});
