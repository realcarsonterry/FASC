import { computeInvoiceReference } from "./billingFlow.ts";

export function getOrderPrefix(region: string): string {
  return region.trim().toUpperCase() || "GLOBAL";
}

export function createOrderSummary(orderId: string, region: string): string {
  const invoiceRef = computeInvoiceReference(orderId, region);
  return `${getOrderPrefix(region)}-${orderId} (${invoiceRef})`;
}
