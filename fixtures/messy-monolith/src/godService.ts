import { normalizeLegacyMetadata } from "./legacyTypes.ts";
import type { LegacyPayload } from "./legacyTypes.ts";

export interface OrderPricingInput {
  subtotal: number;
  quantity: number;
  discountRate: number;
  taxRate: number;
}

export interface OrderPricingSummary {
  subtotal: number;
  bulkDiscountApplied: boolean;
  discountAmount: number;
  taxAmount: number;
  total: number;
}

// Deliberate module-level mutable state inside the monolith fixture.
let processedOrderCount = 0;
const auditTrail: string[] = [];

function roundCurrency(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

function formatAuditEntry(orderId: string, total: number): string {
  return `order=${orderId} total=${total.toFixed(2)}`;
}

export function calculateOrderTotal(input: OrderPricingInput): OrderPricingSummary {
  const { subtotal, quantity, discountRate, taxRate } = input;

  if (
    !Number.isFinite(subtotal) ||
    !Number.isFinite(quantity) ||
    !Number.isFinite(discountRate) ||
    !Number.isFinite(taxRate)
  ) {
    throw new RangeError("Pricing inputs must be finite numbers");
  }

  if (subtotal < 0) {
    throw new RangeError("Subtotal cannot be negative");
  }

  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new RangeError("Quantity must be a non-negative integer");
  }

  if (discountRate < 0 || discountRate > 1) {
    throw new RangeError("Discount rate must be between 0 and 1");
  }

  if (taxRate < 0 || taxRate > 1) {
    throw new RangeError("Tax rate must be between 0 and 1");
  }

  const bulkDiscountApplied = quantity >= 10;
  const effectiveDiscountRate = Math.min(1, discountRate + (bulkDiscountApplied ? 0.05 : 0));
  const discountAmount = roundCurrency(subtotal * effectiveDiscountRate);
  const taxableBase = Math.max(0, roundCurrency(subtotal - discountAmount));
  const taxAmount = roundCurrency(taxableBase * taxRate);
  const total = roundCurrency(taxableBase + taxAmount);

  return {
    subtotal: roundCurrency(subtotal),
    bulkDiscountApplied,
    discountAmount,
    taxAmount,
    total,
  };
}

// Unrelated stateful workflow responsibility mixed into the same God service.
export function recordProcessedOrder(orderId: string, pricing: OrderPricingSummary): number {
  processedOrderCount += 1;
  auditTrail.push(formatAuditEntry(orderId, pricing.total));
  return processedOrderCount;
}

export function getAuditSnapshot(): { count: number; entries: string[] } {
  return {
    count: processedOrderCount,
    entries: [...auditTrail],
  };
}

export function resetGodServiceState(): void {
  processedOrderCount = 0;
  auditTrail.length = 0;
}

// Another unrelated responsibility: customer notice formatting with legacy metadata.
export function buildCustomerNotice(payload: LegacyPayload): string {
  const normalized = normalizeLegacyMetadata(payload.raw);
  const channel = typeof normalized.channel === "string" ? normalized.channel : "email";
  return `[${channel}] Notice for ${payload.id}`;
}
