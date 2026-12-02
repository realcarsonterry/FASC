export interface LegacyPayload {
  id: string;
  raw: any;
  extra?: any;
}

export function normalizeLegacyMetadata(raw: any): Record<string, any> {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  return { ...raw };
}
