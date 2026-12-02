import { getOrderPrefix } from "./orderFlow.ts";

export function computeInvoiceReference(orderId: string, region: string): string {
  const prefix = getOrderPrefix(region);
  return `INV-${prefix}-${orderId}`;
}
