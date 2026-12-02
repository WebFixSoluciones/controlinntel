import { validDate, type EligibleServicePeriod, type RecordData as Row } from "../commercial-core.ts";
import { normalizeSearchText } from "../search.ts";

/**
 * Las notas sin período explícito requieren revisión. Nunca se vinculan solo
 * por una coincidencia de nombre, producto o fecha.
 */
export function recurringNoteMatches(notes: Row[], service: Row, plan: EligibleServicePeriod, byDate: string) {
  const productIds = [service.inventoryProductId, service.planId].filter(Boolean);
  const serviceName = normalizeSearchText(service.planName);
  const cutoff = byDate;

  return notes.flatMap(note => {
    if (note.documentType !== "nota_venta" || note.clientId !== service.clientId || note.status === "borrador") return [];
    return (Array.isArray(note.items) ? note.items : []).flatMap((item: Row, itemIndex: number) => {
      if (item.serviceId && item.serviceId !== service.id) return [];
      if (item.serviceId === service.id && item.periodStart === plan.periodStart && item.periodEnd === plan.periodEnd) {
        return [{ note, itemIndex, exact: true }];
      }
      if (note.status === "anulada") return [];
      const sameService = item.serviceId === service.id || productIds.includes(item.productId)
        || Boolean(service.inventorySku && item.sku === service.inventorySku)
        || Boolean(serviceName && normalizeSearchText(item.name) === serviceName);
      if (!sameService) return [];
      const periodInNotes = /^Período administrativo: (0[1-9]|1[0-2])\/(\d{4})(?=$|[.\s])/u.exec(String(note.notes ?? ""));
      const month = validDate(`${note.administrativePeriod}-01`) ? note.administrativePeriod
        : periodInNotes ? `${periodInNotes[2]}-${periodInNotes[1]}` : undefined;
      // Las fechas de la partida tienen prioridad sobre el mes general de la nota.
      const overlaps = validDate(item.periodStart) && validDate(item.periodEnd)
        ? item.periodStart < plan.periodEnd && item.periodEnd > plan.periodStart
        : month
          ? `${month}-01` < plan.periodEnd && month >= plan.billingStart.slice(0, 7)
          : validDate(note.date) && note.date >= plan.billingStart && note.date <= cutoff;
      return overlaps ? [{ note, itemIndex, exact: false }] : [];
    });
  });
}
