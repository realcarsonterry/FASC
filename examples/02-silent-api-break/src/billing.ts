export class BillingClient {
  public apiToken = "live_token";

  public charge(cents: number): number {
    return cents;
  }
}

export function formatInvoiceId(id: number): string {
  return `INV-${String(id)}`;
}

export interface InvoiceSpec {
  readonly id: string;
  readonly cents: number;
}
