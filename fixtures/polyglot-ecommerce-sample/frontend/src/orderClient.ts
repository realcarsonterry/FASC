// Contract specification: contracts/orders.openapi.yaml
import { formatCents } from "./pricing.js";

export interface OrderItem {
  readonly id: string;
  readonly amountCents: number;
}

export const ORDERS_ENDPOINT = "/api/orders";

export function buildOrderUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${ORDERS_ENDPOINT}`;
}

export function formatOrderSummary(item: OrderItem): string {
  return `${item.id}: ${formatCents(item.amountCents)}`;
}
