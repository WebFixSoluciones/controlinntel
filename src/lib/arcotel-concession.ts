import type { ArcotelConcessionInfo } from "@/types";

export const ARCOTEL_CONCESSION_PREFIX = "arcotelConcession_";

export function concessionDocId(clientId?: string): string {
  return clientId ? `${ARCOTEL_CONCESSION_PREFIX}${clientId}` : "arcotelConcession";
}

export function isArcotelConcessionDocId(id?: string): boolean {
  return id === "arcotelConcession" || Boolean(id && id.startsWith(ARCOTEL_CONCESSION_PREFIX) && id.length > ARCOTEL_CONCESSION_PREFIX.length);
}

export function emptyConcession(clientId?: string): ArcotelConcessionInfo {
  return {
    ...(clientId ? { clientId } : {}),
    titleName: "",
    titleDate: "",
    concessionaireCode: "",
    lastPolicyDate: "",
    reminderDays: 0,
    websiteUrl: "",
    additionalFields: [],
  };
}

/** Omit only the exact legacy demo fingerprint; never clear real concession data. */
export function normalizeConcession(value?: Partial<ArcotelConcessionInfo> | null, clientId?: string): ArcotelConcessionInfo {
  if (!value) return emptyConcession(clientId);
  const demo = value.titleName === "Permiso Único para Prestación de Servicios del Régimen General de Telecomunicaciones"
    && value.titleDate === "2020-08-15" && value.concessionaireCode === "CON-SVA-2024-089"
    && value.lastPolicyDate === "2026-06-15" && value.websiteUrl === "https://www.inntelcorp.com";
  const resolvedClientId = clientId || value.clientId;
  if (!demo) return { ...emptyConcession(resolvedClientId), ...value, ...(resolvedClientId ? { clientId: resolvedClientId } : {}) };
  const additionalFields = (value.additionalFields || []).filter(field => !(
    field.id === "f-1" && field.label === "Número de Trámite Quipux" && field.value === "ARCOTEL-CZT4-2026-0422-M"
    || field.id === "f-2" && field.label === "Resolución ARCOTEL Matriz" && field.value === "ARCOTEL-2020-0582-R"
  ));
  return { ...emptyConcession(resolvedClientId), additionalFields };
}

/** Extrae las concesiones ARCOTEL aisladas por cliente desde systemConfig sin mezclar la ficha global legada. */
export function extractClientConcessions(rows?: Record<string, any>[] | null): Record<string, ArcotelConcessionInfo> {
  const byClient: Record<string, ArcotelConcessionInfo> = {};
  if (!Array.isArray(rows)) return byClient;
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id.startsWith(ARCOTEL_CONCESSION_PREFIX)) continue;
    const clientId = row.id.slice(ARCOTEL_CONCESSION_PREFIX.length);
    if (!clientId) continue;
    byClient[clientId] = normalizeConcession(row, clientId);
  }
  return byClient;
}
