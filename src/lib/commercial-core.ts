import { addMonthsSafely, diffInCalendarDays, formatDateEC, getEcuadorDate } from "./date-utils.ts";
import { calculateLineAmounts, roundUnitPrice, inclusiveUnitPrice, roundCurrency } from "./pricing.ts";

export type RecordData = Record<string, any>;
export class CommercialValidationError extends Error {}
export const cents = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > 100_000_000) throw new CommercialValidationError("Importe inválido.");
  return Math.round(roundCurrency(n) * 100);
};
export const money = (value: number) => value / 100;
export function calculateLines(items: RecordData[]) {
  if (!items?.length || items.length > 100) throw new CommercialValidationError("Selecciona entre 1 y 100 partidas.");
  const lines: RecordData[] = items.map(item => {
    const quantity = Number(item.quantity), unitPrice = Number(item.unitPrice), rate = Number(item.ivaRate);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(rate) || rate < 0 || rate > 100) throw new CommercialValidationError("Cantidad, precio o impuesto inválido.");
    const discount = cents(item.discount ?? 0), base = cents(quantity * unitPrice) - discount;
    if (discount < 0 || base < 0) throw new CommercialValidationError("El descuento excede el valor de la partida.");
    const discountExact = item.discountExact === undefined ? money(discount) : Number(item.discountExact);
    if (!Number.isFinite(discountExact) || discountExact < 0 || discountExact > quantity * unitPrice + 1e-8 || Math.abs(discountExact - money(discount)) > 0.01000001) throw new CommercialValidationError("El descuento preciso no coincide con el descuento de la partida.");
    if (item.unitPriceWithTax !== undefined && inclusiveUnitPrice(unitPrice, item.unitPriceWithTax, rate) === undefined) throw new CommercialValidationError("El precio con IVA no coincide con la tarifa base.");
    const amounts = calculateLineAmounts(unitPrice, quantity, rate, money(discount), { discountExact, unitPriceWithTax: item.unitPriceWithTax });
    // Reconcile the displayed discount with the rounded bases. This also keeps
    // quantity × unit price − discount consistent with the fiscal line base.
    const reconciledDiscount = cents(quantity * unitPrice) - cents(amounts.subtotal);
    return { ...item, quantity, unitPrice, ivaRate: rate, discount: money(reconciledDiscount), ...amounts };
  });
  const subtotal = lines.reduce((s, i) => s + cents(i.subtotal), 0), iva = lines.reduce((s, i) => s + cents(i.ivaAmount), 0);
  return { items: lines, subtotal: money(subtotal), ivaTotal: money(iva), total: money(subtotal + iva), discountTotal:money(lines.reduce((sum,item)=>sum+cents(item.discount||0),0)),
    subtotal15: money(lines.filter(i => i.ivaRate === 15).reduce((s, i) => s + cents(i.subtotal), 0)),
    subtotal0: money(lines.filter(i => i.ivaRate === 0).reduce((s, i) => s + cents(i.subtotal), 0)),
    basesByRate: Object.fromEntries([...new Set(lines.map(i => i.ivaRate))].map(rate => [String(rate), money(lines.filter(i => i.ivaRate === rate).reduce((s, i) => s + cents(i.subtotal), 0))])),
  };
}

const frequencies: Record<string, number> = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 };
const contractDurationMonths: Record<string, number> = { mensual: 1, trimestral: 3, semestral: 6, anual: 12, bianual: 24 };
const monthDifference = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

export function frequencyMonths(frequency?: string): number {
  return frequencies[frequency || "mensual"] || 1;
}

export function nextRenewalAfterPeriod(service: RecordData, periodEnd: string): string {
  if (!validDate(periodEnd)) return periodEnd;
  const prepaid = service.billingType === "prepago";
  return prepaid ? periodEnd : addMonthsSafely(periodEnd, frequencyMonths(service.billingFrequency));
}

export function extendContractEndDate(
  currentEndDate: string,
  duration: string | undefined,
  minInclusiveDate: string,
  fallbackMonths = 12
): string {
  if (!validDate(currentEndDate)) return currentEndDate;
  const stepMonths = (duration && contractDurationMonths[duration]) || fallbackMonths;
  let extended = currentEndDate;
  for (let i = 0; i < 24 && extended < minInclusiveDate; i++) {
    const nextStart = addDays(extended, 1);
    extended = addDays(addMonthsSafely(nextStart, stepMonths), -1);
  }
  return extended;
}

export function resolveInitialRenewalDate(service: RecordData, firstPeriodEnd: string, today: string): string {
  if (!validDate(firstPeriodEnd) || !validDate(today)) return firstPeriodEnd;
  const months = frequencyMonths(service.billingFrequency);
  const staleCutoff = addMonthsSafely(today, -months);
  if (firstPeriodEnd >= staleCutoff) return firstPeriodEnd;
  let candidate = firstPeriodEnd;
  for (let i = 0; i < 120 && candidate < today; i++) {
    candidate = addMonthsSafely(candidate, months);
  }
  return candidate;
}

const SHORT_MONTHS_ES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

export function formatShortMonthYearEs(dateOrPeriod?: string): string {
  if (!dateOrPeriod) return "";
  const match = /^(\d{4})-(\d{2})/.exec(dateOrPeriod);
  if (!match) return dateOrPeriod;
  const year = match[1];
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) return dateOrPeriod;
  return `${SHORT_MONTHS_ES[monthIndex]} ${year}`;
}

export type ServiceRenewalStatus = {
  label: string;
  tone: "rose" | "amber" | "emerald" | "slate";
  daysLeft: number;
  isIndefinite?: boolean;
  isContractExpired?: boolean;
  isContractExpiringSoon?: boolean;
  isExpiringSoon: boolean;
};

export function isServiceIndefinite(service: RecordData): boolean {
  return service?.contractDuration === "indefinido";
}

export function getServiceRenewalStatus(service: RecordData, today = getEcuadorDate()): ServiceRenewalStatus {
  const indefinite = isServiceIndefinite(service);
  const contractEndDate = indefinite ? undefined : service.contractEndDate;
  if (contractEndDate && validDate(contractEndDate)) {
    const contractDiff = diffInCalendarDays(today, contractEndDate);
    if (contractDiff < 0) {
      if (service.autoRenew === true && service.status === "activo") {
        return {
          label: `Renovación auto. (${Math.abs(contractDiff)}d)`,
          tone: "amber",
          daysLeft: contractDiff,
          isContractExpired: true,
          isExpiringSoon: true,
        };
      }
      return {
        label: `Contrato Caducado (${Math.abs(contractDiff)}d)`,
        tone: "rose",
        daysLeft: contractDiff,
        isContractExpired: true,
        isExpiringSoon: true,
      };
    }
    if (contractDiff <= 15) {
      return {
        label: `Contrato por caducar (${contractDiff}d)`,
        tone: "amber",
        daysLeft: contractDiff,
        isContractExpiringSoon: true,
        isExpiringSoon: true,
      };
    }
  }

  const nextDate = service.nextRenewalDate;
  if (!nextDate || !validDate(nextDate)) {
    if (indefinite) {
      return { label: "Sin caducidad", tone: "emerald", daysLeft: 999, isIndefinite: true, isExpiringSoon: false };
    }
    return { label: "Sin fecha", tone: "slate", daysLeft: 999, isExpiringSoon: false };
  }

  const diffDays = diffInCalendarDays(today, nextDate);

  // Servicios indefinidos (sin caducidad): nunca se marcan como caducados ni por vencer;
  // solo informan el estado de su próximo ciclo de facturación.
  if (indefinite) {
    if (diffDays < 0) {
      return {
        label: `Ciclo pendiente (${Math.abs(diffDays)}d)`,
        tone: "amber",
        daysLeft: diffDays,
        isIndefinite: true,
        isExpiringSoon: false,
      };
    }
    if (diffDays === 0) {
      return {
        label: "Sin caducidad · Ciclo hoy",
        tone: "emerald",
        daysLeft: 0,
        isIndefinite: true,
        isExpiringSoon: false,
      };
    }
    return {
      label: `Sin caducidad (${diffDays}d)`,
      tone: "emerald",
      daysLeft: diffDays,
      isIndefinite: true,
      isExpiringSoon: false,
    };
  }

  if (diffDays < 0) {
    return {
      label: `Vencido (${Math.abs(diffDays)}d)`,
      tone: "rose",
      daysLeft: diffDays,
      isExpiringSoon: true,
    };
  }

  const isMonthly = (service.billingFrequency || "mensual") === "mensual";
  if (isMonthly) {
    if (diffDays <= 5) {
      return {
        label: diffDays === 0 ? "Cobra hoy" : `Próx. cobro (${diffDays}d)`,
        tone: "amber",
        daysLeft: diffDays,
        isExpiringSoon: true,
      };
    }
    return {
      label: `Al día (faltan ${diffDays}d)`,
      tone: "emerald",
      daysLeft: diffDays,
      isExpiringSoon: false,
    };
  }

  if (diffDays <= 15) {
    return {
      label: `Por renovar (${diffDays}d)`,
      tone: "amber",
      daysLeft: diffDays,
      isExpiringSoon: true,
    };
  }
  if (diffDays <= 30) {
    return {
      label: `Por renovar (${diffDays}d)`,
      tone: "amber",
      daysLeft: diffDays,
      isExpiringSoon: false,
    };
  }
  return {
    label: `Al día (faltan ${diffDays}d)`,
    tone: "emerald",
    daysLeft: diffDays,
    isExpiringSoon: false,
  };
}
export function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value + "T12:00:00Z").toISOString().slice(0, 10) === value;
}
export function dateOnDay(month: string, day: number) {
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new CommercialValidationError("Día de cobro inválido.");
  const [y, m] = month.split("-").map(Number);
  return `${month.slice(0, 7)}-${String(Math.min(day, new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, "0")}`;
}

export function serviceBillingStart(service: RecordData): string | undefined {
  return service.billingPeriodStartDate || service.contractStartDate || service.installationDate;
}

export function isServiceBillable(service: RecordData, period: string) {
  return service.status === "activo" && service.isBillableInCurrentCycle !== false
    && !(Array.isArray(service.excludedBillingMonths) && service.excludedBillingMonths.includes(period));
}

function servicePeriod(service: RecordData, month: number, year: number) {
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2020 || year > 2100) throw new CommercialValidationError("Período inválido.");
  const skip = (reason: string) => ({ eligible: false as const, serviceId: String(service.id), reason });
  if (service.status !== "activo" || service.isBillableInCurrentCycle === false) return skip("Servicio no activo o no facturable.");
  const start = serviceBillingStart(service);
  if (!start || !validDate(start)) return skip("Falta fecha válida de activación.");
  const effectiveContractEnd = isServiceIndefinite(service) ? undefined : service.contractEndDate;
  if (service.contractStartDate && start < service.contractStartDate) return skip("El inicio del período debe coincidir con el inicio del contrato o ser posterior.");
  if (effectiveContractEnd && (!validDate(effectiveContractEnd) || start > effectiveContractEnd)) return skip("El inicio del período debe estar dentro de la vigencia del contrato.");
  const months = frequencies[service.billingFrequency || "mensual"];
  if (!months) return skip("Frecuencia no válida.");
  const selected = `${year}-${String(month).padStart(2, "0")}-01`;
  const anchor = service.cycleAnchor || "aniversario";
  const origin = anchor === "calendario" ? start.slice(0, 7) + "-01" : start;
  const offset = monthDifference(origin, selected);
  if (offset < 0 || offset % months !== 0) return skip("No inicia un ciclo de este servicio en el mes elegido.");
  const periodStart = addMonthsSafely(origin, offset), periodEnd = addMonthsSafely(origin, offset + months);
  if (!isServiceBillable(service, periodStart.slice(0, 7))) return skip("Servicio excluido de este período.");
  if (periodStart < start && !service.firstPeriodPolicy) return skip("Define la política del primer período parcial.");
  let autoRenewedContractEndDate: string | undefined;
  if (effectiveContractEnd) {
    const exceedsStart = periodStart > effectiveContractEnd;
    const exceedsEnd = periodEnd > addDays(effectiveContractEnd, 1);
    if (exceedsStart || exceedsEnd) {
      if (service.autoRenew === true) {
        const minInclusiveEnd = addDays(periodEnd, -1);
        autoRenewedContractEndDate = extendContractEndDate(
          effectiveContractEnd,
          service.contractDuration,
          minInclusiveEnd,
          Math.max(12, months)
        );
      } else {
        if (exceedsStart) return skip("Contrato vencido; requiere renovación.");
        return skip("El ciclo excede el contrato; requiere ajuste o renovación.");
      }
    }
  }
  const prepaid = service.billingType === "prepago";
  const billingStart = periodStart < start ? start : periodStart;
  const issueDate = prepaid ? billingStart : periodEnd;
  let dueDate=addDays(issueDate,Number(service.creditDays??0));
  if(service.creditDays===undefined&&service.billingDay){dueDate=dateOnDay(issueDate,Number(service.billingDay));if(dueDate<issueDate)dueDate=dateOnDay(addMonthsSafely(issueDate,1),Number(service.billingDay));}
  let noticeDate=dueDate;
  if(service.advanceNoticeDay){noticeDate=dateOnDay(dueDate,Number(service.advanceNoticeDay));if(noticeDate>dueDate)noticeDate=dateOnDay(addMonthsSafely(dueDate,-1),Number(service.advanceNoticeDay));}
  const unitPrice = service.customPrice ?? service.basePrice;
  const rate = service.ivaRate;
  if (unitPrice === undefined || !Number.isFinite(Number(unitPrice)) || Number(unitPrice) < 0 ||
    rate === undefined || !Number.isFinite(Number(rate)) || Number(rate) < 0 || Number(rate) > 100) {
    return skip("Revisa la tarifa y el impuesto del servicio.");
  }
  if (cents(unitPrice) === 0 && !service.zeroPriceReason) return skip("La gratuidad requiere motivo.");
  const ratio = billingStart !== periodStart && service.firstPeriodPolicy === "prorrateo" ? diffInCalendarDays(billingStart, periodEnd) / diffInCalendarDays(periodStart, periodEnd) : 1;
  return { eligible: true as const, serviceId: String(service.id), periodStart, periodEnd, billingStart, issueDate,
    dueDate,noticeDate,
    ...(autoRenewedContractEndDate ? { autoRenewedContractEndDate } : {}),
    key: `${service.id}_${periodStart}_${periodEnd}`,
    line: { id: `period-${service.id}`, serviceId: service.id, productId: service.inventoryProductId || service.planId,
      sku: service.inventorySku || "SRV", name: service.planName, description: `Período del ${formatDateEC(billingStart)} al ${formatDateEC(addDays(periodEnd, -1))} (${prepaid ? "PREPAGO" : "POSPAGO"})`,
      unit: "servicio", quantity: 1, unitPrice: ratio === 1 ? roundUnitPrice(Number(unitPrice)) : money(cents(Number(unitPrice) * ratio)), ivaRate: Number(rate), discount: 0, periodStart, periodEnd, zeroPriceReason:service.zeroPriceReason||"" },
  };
}

export function planServicePeriod(service: RecordData, month: number, year: number, today: string) {
  const period = servicePeriod(service, month, year);
  return period.eligible && period.issueDate > today
    ? { eligible: false as const, serviceId: String(service.id), reason: "El período todavía no es exigible." }
    : period;
}

// Manual issuance may anticipate a contractual period. The scheduler still uses
// planServicePeriod and never anticipates postpaid or future periods.
export function planManualServicePeriod(service: RecordData, month: number, year: number) {
  return servicePeriod(service, month, year);
}

export function initialServicePeriod(service: RecordData) {
  const start = serviceBillingStart(service);
  if (!start || !validDate(start)) return { eligible: false as const, serviceId: String(service.id), reason: "Selecciona el inicio del período." };
  if (Number(start.slice(0, 4)) < 2020 || Number(start.slice(0, 4)) > 2100) {
    return { eligible: false as const, serviceId: String(service.id), reason: "El inicio del período debe estar entre 2020 y 2100." };
  }
  return servicePeriod(service, Number(start.slice(5, 7)), Number(start.slice(0, 4)));
}

export type EligibleServicePeriod = Extract<ReturnType<typeof planServicePeriod>, { eligible: true }>;

export function paymentDueOnIssue(plans: EligibleServicePeriod[], emissionDate: string): string {
  const earliestDue = plans.map(plan => plan.dueDate).sort()[0];
  return earliestDue < emissionDate ? emissionDate : earliestDue;
}

function scheduledIssueDate(service: RecordData, earliest: string) {
  if (service.billingDay == null) return earliest;
  const day = Number(service.billingDay);
  const candidate = dateOnDay(earliest, day);
  return candidate < earliest ? dateOnDay(addMonthsSafely(earliest, 1), day) : candidate;
}

export function scheduledServicePeriods(service: RecordData, today: string): EligibleServicePeriod[] {
  if (!validDate(today) || service.automaticBillingEnabled === false) return [];
  const periods: EligibleServicePeriod[] = [];
  // Un período pospago anual puede empezar trece meses antes si la emisión pasa al mes siguiente.
  for (let offset = 13; offset >= 0; offset--) {
    const [year, month] = addMonthsSafely(today, -offset).split("-").map(Number);
    if (year < 2020 || year > 2100) continue;
    const plan = servicePeriod(service, month, year);
    if (plan.eligible && scheduledIssueDate(service, plan.issueDate) === today) periods.push(plan);
  }
  return periods;
}

export function previewScheduledService(service: RecordData, today: string) {
  if (service.automaticBillingEnabled === false) return { reason: "Emisión automática desactivada. Puedes emitir manualmente." };
  const start = serviceBillingStart(service);
  if (!start || !validDate(start)) return { reason: "Selecciona el inicio del período." };
  const [year, month] = start.split("-").map(Number);
  if (year < 2020 || year > 2100) return { reason: "La fecha de inicio debe estar entre 2020 y 2100." };
  if (service.contractEndDate && (!validDate(service.contractEndDate) || service.contractEndDate < start)) {
    return { reason: "La vigencia debe terminar en la fecha de inicio o después." };
  }
  const startMonth = start.slice(0, 7) + "-01";
  const earliest = addMonthsSafely(today.slice(0, 7) + "-01", -13);
  const from = startMonth > earliest ? startMonth : earliest;
  for (let index = 0; index <= 25; index++) {
    const [year, month] = addMonthsSafely(from, index).split("-").map(Number);
    if (year < 2020 || year > 2100) continue;
    const plan = servicePeriod(service, month, year);
    if (!plan.eligible) continue;
    const emissionDate = scheduledIssueDate(service, plan.issueDate);
    if (emissionDate < today) continue;
    const period = plan.periodStart.slice(0, 7);
    if (service.lastBilledPeriod && (period <= service.lastBilledPeriod ||
      (service.billingFrequency === "anual" && period.slice(0, 4) === service.lastBilledPeriod))) continue;
    return { emissionDate, plans: [plan], dueDate: paymentDueOnIssue([plan], emissionDate) };
  }
  const first = planServicePeriod(service, month, year, addMonthsSafely(start, 13));
  return { reason: first.eligible ? "No hay un período pendiente para las próximas corridas. Revisa la vigencia en Ventas recurrentes." : first.reason };
}
export const MAX_BANK_VALUE_DAYS = 7;

/**
 * Fecha máxima permitida para cobros, pagos CxP, gastos, anticipos y transferencias:
 * contempla transferencias bancarias / SPI en fines de semana, feriados o fuera de horario
 * cuya fecha efectiva bancaria corresponde al próximo día hábil (hasta +7 días).
 */
export function maxPaymentDateAllowed(today = getEcuadorDate()): string {
  return validDate(today) ? addDays(today, MAX_BANK_VALUE_DAYS) : today;
}

/**
 * Corte superior unificado para métricas de caja, dashboard y reportes:
 * respeta cierres históricos (`to < maxDate`) e incluye fechas efectivas bancarias
 * válidas dentro de la ventana, excluyendo fechas futuras erróneas (> hoy + 7 días).
 */
export function effectiveCashCutoff(to = "", today = getEcuadorDate()): string {
  const maxDate = maxPaymentDateAllowed(today);
  return to && validDate(to) && to < maxDate ? to : maxDate;
}

export function addDays(value: string, days: number) {
  if (!validDate(value) || !Number.isInteger(days) || Math.abs(days) > 3650) throw new CommercialValidationError("Fecha o plazo inválido.");
  const date = new Date(value + "T12:00:00Z"); date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function chargeBalance(charge: RecordData) {
  if (charge.status === "anulado") return 0;
  return charge.balanceRemaining === undefined ? Math.max(0, cents(charge.total) - cents(charge.paidAmount ?? (charge.status === "pagado" ? charge.total : 0))) : cents(charge.balanceRemaining);
}
export function isRecordedFinancialMovement(movement: RecordData) {
  return !movement.deletedAt && !["anulado", "anulada", "borrador"].includes(movement.status)
    && (movement.type === "ingreso" || movement.type === "egreso");
}

export function isExternalCashMovement(movement: RecordData) {
  return isRecordedFinancialMovement(movement) && !movement.transferId
    && !String(movement.category).startsWith("transferencia")
    && !["apertura", "ajuste_conciliacion"].includes(movement.category);
}

/** Only dated, effective cash flows. Bank balances may also contain internal movements. */
export function externalCash<T extends RecordData>(movements: T[], from = "", to = "") {
  return movements.filter(movement => {
    if (!isExternalCashMovement(movement)) return false;
    const date = String(movement.date || "").slice(0, 10);
    return validDate(date) && (!from || date >= from) && (!to || date <= to);
  });
}

export function cashTotals(movements: RecordData[]) {
  let income = 0;
  let expenses = 0;
  for (const movement of movements) {
    if (movement.type === "ingreso") income += cents(movement.amount);
    else if (movement.type === "egreso") expenses += cents(movement.amount);
  }
  return { ingresos: money(income), egresos: money(expenses), neto: money(income - expenses) };
}

export function monthlyCashSummary(movements: RecordData[], today: string) {
  const current = today.slice(0, 7) + "-01";
  const cash = externalCash(movements, addMonthsSafely(current, -5), effectiveCashCutoff("", today));
  return Array.from({ length: 6 }, (_, index) => {
    const mes = addMonthsSafely(current, index - 5).slice(0, 7);
    return { mes, ...cashTotals(cash.filter(movement => String(movement.date).startsWith(mes))) };
  });
}
