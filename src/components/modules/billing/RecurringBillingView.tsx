"use client";

import { createSearchMatcher } from "@/lib/search";
import { clientSearchFields } from "@/lib/client-search";
import { ActionIconButton } from "@/components/ui/ActionIconButton";

import React, { useState, useMemo, useEffect } from "react";
import { useApp } from "@/lib/state";
import {
  addDays,
  calculateLines,
  formatShortMonthYearEs,
  getServiceRenewalStatus,
  isServiceBillable,
  isServiceIndefinite,
  planManualServicePeriod,
} from "@/lib/commercial-core";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { diffInCalendarDays, formatDateEC, getEcuadorDate } from "@/lib/date-utils";
import { api } from "@/lib/api-client";
import { useToast } from "@/lib/toast-context";
import { Client, ClientService, ServiceBillingFrequency, ServiceStatus, SriInvoice } from "@/types";
import {
  Calendar,
  CheckCircle2,
  RefreshCw,
  Search,
  ChevronDown,
  ChevronUp,
  MessageCircle,
  Mail,
  Ban,
  Receipt,
  BellRing,
  Trash2,
  ClipboardList,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { DocumentTablePagination, useDocumentPagination } from "@/components/ui/DocumentTablePagination";
import { RecurringScheduleControl } from "./RecurringScheduleControl";

const MONTHS = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

const RECURRING_VIEWS = [
  { id: "lote", label: "Facturación", icon: Receipt },
  { id: "renovaciones", label: "Renovaciones", icon: BellRing },
  { id: "control", label: "Control automático", icon: ClipboardList },
] as const;

type LoteStatusFilter = "todos" | "pendiente" | "programado" | "facturado";

function formatCompactPeriodRange(startIso?: string, endExclusiveIso?: string): string {
  if (!startIso || !endExclusiveIso) return "";
  const endInclusive = addDays(endExclusiveIso, -1);
  const startFmt = formatDateEC(startIso);
  const endFmt = formatDateEC(endInclusive);
  if (startIso.slice(0, 4) === endInclusive.slice(0, 4)) {
    return `${startFmt.slice(0, 5)} al ${endFmt}`;
  }
  return `${startFmt} al ${endFmt}`;
}

interface RecurringBillingViewProps {
  onOpenInvoiceRide?: (inv: SriInvoice) => void;
}

export function RecurringBillingView({ onOpenInvoiceRide }: RecurringBillingViewProps) {
  const {
    clients,
    clientServices,
    inventoryProducts,
    billingInvoices,
    updateClientService,
    setServiceBillingExclusion,
    deleteClientService,
    renewClientService,
    emitRecurringInvoiceForClient,
    startBillingRun,
    processBillingRun,
    refresh,
  } = useApp();
  const { showSuccess, showError, showConfirm } = useToast();

  const [subView, setSubView] = useState<(typeof RECURRING_VIEWS)[number]["id"]>("lote");
  const [loteStatusFilter, setLoteStatusFilter] = useState<LoteStatusFilter>("todos");

  // Period selection
  const params = useSearchParams();
  const [todayYear, todayMonth] = getEcuadorDate().split("-").map(Number);
  const requestedPeriod = params.get("periodo") || "";
  const [requestedYear, requestedMonth] = /^20\d{2}-(0[1-9]|1[0-2])$/.test(requestedPeriod)
    ? requestedPeriod.split("-").map(Number)
    : [todayYear, todayMonth];
  const clientFilter = params.get("cliente");
  const requestedServices = params.getAll("servicio").join(",");
  const [selectedMonth, setSelectedMonth] = useState<string>(MONTHS[requestedMonth - 1]);
  const [selectedYear, setSelectedYear] = useState<number>(requestedYear);
  const [frequencyFilter, setFrequencyFilter] = useState<"todos" | ServiceBillingFrequency>("todos");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedClientId, setExpandedClientId] = useState<string | null>(null);
  const [emittingClientId, setEmittingClientId] = useState<string | null>(null);
  const [emittingBatch, setEmittingBatch] = useState(false);
  const [batchProgress, setBatchProgress] = useState("");
  const [savedRuns, setSavedRuns] = useState<{ id: string; units: { index: number; status: string }[] }[]>([]);
  const loadRuns = async () =>
    setSavedRuns((await api<{ runs: { id: string; units: { index: number; status: string }[] }[] }>("/api/commercial")).runs);
  useEffect(() => {
    void loadRuns().catch(() => {});
  }, []);

  // Filter for Renovaciones tab
  const [renewalFilter, setRenewalFilter] = useState<"por_renovar" | "no_facturados" | "inactivos" | "todos">("todos");

  const selectedMonthNum = Math.max(1, MONTHS.indexOf(selectedMonth) + 1);
  const periodKey = `${selectedYear}-${String(selectedMonthNum).padStart(2, "0")}`;
  const periodDocuments = useMemo(() => {
    const byService = new Map<string, { issued: boolean; cancelled: boolean; docNumber?: string }>();
    const cancelledIds = new Set<string>();
    for (const invoice of billingInvoices) {
      if (invoice.documentType !== "nota_venta" || invoice.status === "borrador") continue;
      const cancelled = invoice.status === "anulada";
      if (cancelled) cancelledIds.add(invoice.id);
      for (const item of invoice.items || []) {
        if (!item.serviceId || item.periodStart?.slice(0, 7) !== periodKey) continue;
        const evidence = byService.get(item.serviceId) || { issued: false, cancelled: false };
        byService.set(item.serviceId, {
          issued: evidence.issued || !cancelled,
          cancelled: evidence.cancelled || cancelled,
          docNumber: !cancelled ? invoice.documentNumber : evidence.docNumber,
        });
      }
    }
    return { byService, cancelledIds };
  }, [billingInvoices, periodKey]);

  // Helper: calculate days until renewal (unified Ecuador TZ & frequency-aware rules)
  const getRenewalStatus = (svc: ClientService) => getServiceRenewalStatus(svc, getEcuadorDate());

  // Group recurring clients with their services
  const recurringClientsRows = useMemo(() => {
    const matches = createSearchMatcher(searchQuery);
    const serviceFilter = new Set(requestedServices.split(",").filter(Boolean));
    const today = getEcuadorDate();

    return clients
      .filter((client) => client.status === "activo" && (!clientFilter || client.id === clientFilter))
      .map((client) => {
        const allClientServices = clientServices.filter(
          (s) => s.clientId === client.id && s.status !== "retirado" && (!serviceFilter.size || serviceFilter.has(s.id))
        );
        if (allClientServices.length === 0) return null;

        const matchingFreqServices = allClientServices.filter((s) => {
          const freq = s.billingFrequency || "mensual";
          return frequencyFilter === "todos" || freq === frequencyFilter;
        });
        if (matchingFreqServices.length === 0) return null;

        const plans = matchingFreqServices.map((rawService) => {
          const product =
            rawService.ivaRate === undefined || rawService.ivaRate === null
              ? inventoryProducts.find((p) => p.id === (rawService.inventoryProductId || rawService.planId))
              : undefined;
          const service =
            product && product.ivaRate !== undefined ? { ...rawService, ivaRate: Number(product.ivaRate) } : rawService;
          const evidence = periodDocuments.byService.get(service.id);
          const legacyBilled =
            service.lastBilledPeriod === periodKey ||
            (service.billingFrequency === "anual" && service.lastBilledPeriod === String(selectedYear));
          const legacyInvoiceId = service.lastBilledInvoiceId || service.saleInvoiceId;
          const cancelled = Boolean(
            evidence?.cancelled || (legacyBilled && legacyInvoiceId && periodDocuments.cancelledIds.has(legacyInvoiceId))
          );
          const issued = Boolean(evidence?.issued || (legacyBilled && !cancelled));
          // Plan para el mes seleccionado (incluyendo cálculo de monto real incluso si ya se emitió)
          const plan = planManualServicePeriod(service, selectedMonthNum, selectedYear);
          const referencePlan = plan.eligible
            ? plan
            : planManualServicePeriod(
                { ...service, status: "activo", isBillableInCurrentCycle: true, excludedBillingMonths: [] },
                selectedMonthNum,
                selectedYear
              );
          return { service, plan, referencePlan, issued, cancelled, docNumber: evidence?.docNumber };
        });

        const issuedPlans = plans.filter((p) => p.issued);
        const available = plans.filter(({ plan, issued }) => plan.eligible && !issued);
        const dueNowPlans = available.filter(({ plan }) => plan.eligible && plan.issueDate <= today);
        const scheduledFuturePlans = available.filter(({ plan }) => plan.eligible && plan.issueDate > today);
        const excludedPlans = plans.filter(({ plan, issued }) => !issued && !plan.eligible);

        const billableServices = available.map((p) => p.service);
        const dueNowServices = dueNowPlans.map((p) => p.service);

        const eligibleLines = available.flatMap(({ plan }) => (plan.eligible ? [plan.line] : []));
        const dueNowLines = dueNowPlans.flatMap(({ plan }) => (plan.eligible ? [plan.line] : []));
        const scheduledFutureLines = scheduledFuturePlans.flatMap(({ plan }) => (plan.eligible ? [plan.line] : []));
        const issuedLines = issuedPlans.flatMap(({ referencePlan, service }) =>
          referencePlan.eligible
            ? [referencePlan.line]
            : [
                {
                  id: `issued-${service.id}`,
                  quantity: 1,
                  unitPrice: Number(service.customPrice ?? service.basePrice ?? 0),
                  ivaRate: Number(service.ivaRate ?? 0),
                  discount: 0,
                },
              ]
        );

        const calculated = eligibleLines.length ? calculateLines(eligibleLines) : { subtotal: 0, ivaTotal: 0, total: 0 };
        const issuedCalculated = issuedLines.length ? calculateLines(issuedLines) : { subtotal: 0, ivaTotal: 0, total: 0 };
        const dueNowTotal = dueNowLines.length ? calculateLines(dueNowLines).total : 0;
        const scheduledFutureTotal = scheduledFutureLines.length ? calculateLines(scheduledFutureLines).total : 0;

        const subtotal = calculated.subtotal;
        const iva = calculated.ivaTotal;
        const total = calculated.total;

        const relevantPlans = plans.filter(({ plan, issued }) => plan.eligible || issued);
        const alreadyBilledInPeriod = relevantPlans.length > 0 && relevantPlans.every((p) => p.issued);

        // Estado unificado en 4 categorías claras y sin ambigüedad
        const rowState: "facturado" | "pendiente" | "programado" | "excluido" = alreadyBilledInPeriod
          ? "facturado"
          : dueNowPlans.length > 0
          ? "pendiente"
          : scheduledFuturePlans.length > 0
          ? "programado"
          : "excluido";

        // Rango del ciclo cubierto en el mes seleccionado
        const primaryPlanEntry =
          dueNowPlans[0] || scheduledFuturePlans[0] || issuedPlans[0] || plans.find((p) => p.referencePlan.eligible);
        const primaryPlan = primaryPlanEntry?.plan.eligible
          ? primaryPlanEntry.plan
          : primaryPlanEntry?.referencePlan.eligible
          ? primaryPlanEntry.referencePlan
          : undefined;
        const periodRangeLabel = primaryPlan
          ? formatCompactPeriodRange(primaryPlan.billingStart, primaryPlan.periodEnd)
          : `${selectedMonth.slice(0, 3)} ${selectedYear}`;

        // Fecha clave única (Emisión o Próxima Renovación) + texto humano claro
        const earliestDueDate = dueNowPlans
          .map(({ plan }) => (plan.eligible ? plan.issueDate : ""))
          .filter(Boolean)
          .sort()[0];
        const nextIssueDate = scheduledFuturePlans
          .map(({ plan }) => (plan.eligible ? plan.issueDate : ""))
          .filter(Boolean)
          .sort()[0];
        const nextRenewalDate = matchingFreqServices
          .map((s) => s.nextRenewalDate || "")
          .filter(Boolean)
          .sort()[0];

        let keyDateLabel = "—";
        let keyDateSubtext = "";
        let keyDateTone: "rose" | "amber" | "sky" | "emerald" | "slate" = "slate";

        if (rowState === "pendiente" && earliestDueDate) {
          keyDateLabel = formatDateEC(earliestDueDate);
          const diff = diffInCalendarDays(today, earliestDueDate);
          keyDateSubtext = diff < 0 ? `Atrasado ${Math.abs(diff)} días` : "Se emite hoy";
          keyDateTone = diff < 0 ? "rose" : "amber";
        } else if (rowState === "programado" && nextIssueDate) {
          keyDateLabel = formatDateEC(nextIssueDate);
          const diff = diffInCalendarDays(today, nextIssueDate);
          keyDateSubtext = diff === 1 ? "Se emite mañana" : `Se emite en ${diff} días`;
          keyDateTone = diff <= 5 ? "amber" : "sky";
        } else if (rowState === "facturado" && nextRenewalDate) {
          keyDateLabel = formatDateEC(nextRenewalDate);
          const diff = diffInCalendarDays(today, nextRenewalDate);
          const allIndefinite = matchingFreqServices.every((s) => isServiceIndefinite(s));
          if (allIndefinite) {
            keyDateSubtext =
              diff > 0
                ? `Próx. ciclo en ${diff} días`
                : diff === 0
                ? "Ciclo hoy"
                : `Ciclo pendiente (${Math.abs(diff)}d)`;
            keyDateTone = diff < 0 ? "amber" : "emerald";
          } else {
            keyDateSubtext =
              diff > 0
                ? `Renueva en ${diff} días`
                : diff === 0
                ? "Renueva hoy"
                : `Ciclo pendiente (${Math.abs(diff)}d)`;
            keyDateTone = diff < 0 ? "amber" : "emerald";
          }
        } else if (nextRenewalDate) {
          keyDateLabel = formatDateEC(nextRenewalDate);
          keyDateSubtext = excludedPlans[0] && !excludedPlans[0].plan.eligible ? excludedPlans[0].plan.reason : "Fuera de ciclo";
        }

        const freqLabels: Record<string, string> = {
          mensual: "Mensual",
          trimestral: "Trimestral",
          semestral: "Semestral",
          anual: "Anual",
        };
        const distinctFreqs = [
          ...new Set(matchingFreqServices.map((s) => freqLabels[s.billingFrequency || "mensual"] || "Mensual")),
        ];
        const freqLabel = distinctFreqs.join(" / ") || "Mensual";

        const hasPrepago = matchingFreqServices.some((s) => s.billingType === "prepago");
        const hasPostpago = matchingFreqServices.some((s) => s.billingType === "pospago" || s.billingType === "postpago");
        const modalityLabel = hasPrepago && hasPostpago ? "MIXTO" : hasPrepago ? "PREPAGO" : "POSTPAGO";

        const serviceSummary =
          matchingFreqServices.length === 1
            ? matchingFreqServices[0].planName
            : `${matchingFreqServices[0].planName} +${matchingFreqServices.length - 1}`;

        const servicePlanById = new Map(plans.map((entry) => [entry.service.id, entry]));

        return {
          client,
          services: matchingFreqServices,
          serviceSummary,
          billableServices,
          dueNowServices,
          dueNowCount: dueNowPlans.length,
          scheduledFutureCount: scheduledFuturePlans.length,
          issuedCount: issuedPlans.length,
          excludedCount: excludedPlans.length,
          dueNowTotal,
          scheduledFutureTotal,
          issuedTotal: issuedCalculated.total,
          issuedIva: issuedCalculated.ivaTotal,
          rowState,
          periodRangeLabel,
          keyDateLabel,
          keyDateSubtext,
          keyDateTone,
          nextIssueDate,
          daysUntilNextIssue: nextIssueDate ? diffInCalendarDays(today, nextIssueDate) : undefined,
          servicePlanById,
          exclusionReasons: plans
            .filter((p) => !p.plan.eligible && !p.issued)
            .map((p) => ({
              id: p.service.id,
              name: p.service.planName,
              reason: !p.plan.eligible ? p.plan.reason : "",
            })),
          subtotal,
          iva,
          total,
          alreadyBilledInPeriod,
          canReissue: available.some((p) => p.cancelled),
          freqLabel,
          hasPrepago,
          hasPostpago,
          modalityLabel,
        };
      })
      .filter((row): row is NonNullable<typeof row> => {
        if (!row) return false;
        return matches(...clientSearchFields(row.client), ...row.services.map((service) => service.planName));
      });
  }, [
    clients,
    clientServices,
    inventoryProducts,
    frequencyFilter,
    searchQuery,
    clientFilter,
    requestedServices,
    periodKey,
    selectedMonth,
    selectedMonthNum,
    selectedYear,
    periodDocuments,
  ]);

  const filteredLoteRows = useMemo(() => {
    if (loteStatusFilter === "todos") return recurringClientsRows;
    return recurringClientsRows.filter((row) => row.rowState === loteStatusFilter);
  }, [recurringClientsRows, loteStatusFilter]);

  // All services enriched with client for Renovaciones tab
  const enrichedServices = useMemo(() => {
    const matches = createSearchMatcher(searchQuery);
    return clientServices
      .filter((s) => s.status !== "retirado")
      .map((svc) => {
        const client = clients.find((c) => c.id === svc.clientId);
        const renewal = getRenewalStatus(svc);
        const isBillable = isServiceBillable(svc, periodKey);
        return { svc, client, renewal, isBillable };
      })
      .filter((item) => {
        if (!item.client) return false;
        if (frequencyFilter !== "todos" && (item.svc.billingFrequency || "mensual") !== frequencyFilter) {
          return false;
        }
        if (!matches(...clientSearchFields(item.client), item.svc.planName)) return false;
        if (renewalFilter === "por_renovar") {
          return (
            item.client.status === "activo" &&
            (item.svc.status === "activo" || item.svc.status === "por_renovar") &&
            (item.renewal.isExpiringSoon || item.svc.status === "por_renovar")
          );
        }
        if (renewalFilter === "no_facturados") {
          return !item.isBillable;
        }
        if (renewalFilter === "inactivos") {
          return item.svc.status === "inactivo" || item.svc.status === "suspendido";
        }
        return true;
      })
      .sort((a, b) => a.renewal.daysLeft - b.renewal.daysLeft);
  }, [clientServices, clients, frequencyFilter, searchQuery, renewalFilter, periodKey]);

  const lotePage = useDocumentPagination(filteredLoteRows, [
    selectedMonth,
    String(selectedYear),
    searchQuery,
    frequencyFilter,
    loteStatusFilter,
  ]);
  const renewalsPage = useDocumentPagination(enrichedServices, [
    selectedMonth,
    String(selectedYear),
    searchQuery,
    frequencyFilter,
    renewalFilter,
  ]);

  // Summary KPIs
  const summaryStats = useMemo(() => {
    const totalClients = recurringClientsRows.length;
    const facturadosClients = recurringClientsRows.filter((r) => r.rowState === "facturado").length;
    const pendienteClients = recurringClientsRows.filter((r) => r.rowState === "pendiente").length;
    const programadoClients = recurringClientsRows.filter((r) => r.rowState === "programado").length;

    const dueNowServices = recurringClientsRows.reduce((sum, r) => sum + r.dueNowCount, 0);
    const scheduledFutureServices = recurringClientsRows.reduce((sum, r) => sum + r.scheduledFutureCount, 0);
    const issuedServices = recurringClientsRows.reduce((sum, r) => sum + r.issuedCount, 0);

    const dueNowAmount = recurringClientsRows.reduce((sum, r) => sum + r.dueNowTotal, 0);
    const scheduledFutureAmount = recurringClientsRows.reduce((sum, r) => sum + r.scheduledFutureTotal, 0);

    const dueSoonCount = clientServices.filter((s) => {
      if (
        (s.status !== "activo" && s.status !== "por_renovar") ||
        !clients.some((client) => client.id === s.clientId && client.status === "activo")
      ) {
        return false;
      }
      const ren = getRenewalStatus(s);
      return ren.isExpiringSoon || s.status === "por_renovar";
    }).length;

    return {
      totalClients,
      facturadosClients,
      pendienteClients,
      programadoClients,
      dueNowServices,
      scheduledFutureServices,
      issuedServices,
      dueNowAmount: Math.round(dueNowAmount * 100) / 100,
      scheduledFutureAmount: Math.round(scheduledFutureAmount * 100) / 100,
      dueSoonCount,
    };
  }, [recurringClientsRows, clientServices, clients]);

  // Emit single client recurring invoice
  const handleEmitClientInvoice = async (clientId: string, clientName: string) => {
    setEmittingClientId(clientId);
    try {
      const inv = await emitRecurringInvoiceForClient(
        clientId,
        selectedMonthNum,
        selectedYear,
        recurringClientsRows.find((row) => row.client.id === clientId)?.billableServices.map((service) => service.id)
      );
      if (inv) {
        showSuccess(
          "Nota de Venta Recurrente Emitida",
          `Se emitió la Nota de Venta ${inv.documentNumber} para ${clientName} por $${inv.total.toFixed(2)}.`
        );
        if (onOpenInvoiceRide) {
          onOpenInvoiceRide(inv);
        }
      } else {
        showError("Sin servicios facturables", "El cliente no tiene servicios marcados como Facturables para este ciclo.");
      }
    } catch (err: any) {
      showError("Error", err?.message || "No se pudo emitir la nota de venta recurrente.");
    } finally {
      setEmittingClientId(null);
    }
  };

  const resumeBillingRun = async (run: { id: string; units: { index: number; status: string }[] }) => {
    setEmittingBatch(true);
    const failures: string[] = [];
    let done = run.units.filter((unit) => unit.status === "completed").length;
    try {
      for (const unit of run.units.filter((unit) => unit.status !== "completed")) {
        setBatchProgress(`${done}/${run.units.length}`);
        const result = await processBillingRun(run.id, unit.index);
        if (result.status === "completed") done++;
        else failures.push(result.error || "Unidad pendiente de revisión.");
      }
      setBatchProgress(`${done}/${run.units.length}`);
      await refresh();
      await loadRuns();
      if (failures.length) showError("Lote con incidencias", failures.slice(0, 3).join(" · "));
      else showSuccess("Lote completado", `${done} documentos confirmados. El resultado queda guardado.`);
    } catch (error) {
      showError("Lote pendiente", error instanceof Error ? error.message : "Puedes reanudar el lote guardado.");
    } finally {
      setEmittingBatch(false);
    }
  };

  const handleEmitBatch = async () => {
    const pending = recurringClientsRows.filter((row) => row.dueNowServices.length > 0);
    if (!pending.length) {
      showError(
        "Sin pendientes hoy",
        "Todos los servicios exigibles hasta hoy ya están facturados; los demás están programados para su fecha."
      );
      return;
    }
    try {
      setEmittingBatch(true);
      const run = await startBillingRun(
        pending.map((row) => ({
          clientId: row.client.id,
          month: selectedMonthNum,
          year: selectedYear,
          serviceIds: row.dueNowServices.map((service) => service.id),
          expectedTotal: row.dueNowTotal,
        }))
      );
      await resumeBillingRun(run);
    } catch (error) {
      showError("No se inició el lote", error instanceof Error ? error.message : "Revisa los servicios.");
      setEmittingBatch(false);
    }
  };

  // Eliminar un servicio recurrente individual
  const handleDeleteService = (serviceId: string, planName: string, clientName: string) => {
    showConfirm(
      "¿Eliminar Servicio Recurrente?",
      `Se retirará el servicio "${planName}" de ${clientName} de futuras emisiones. Sus deudas y cobros anteriores se conservan.`,
      async () => {
        try {
          await deleteClientService(serviceId);
          showSuccess("Servicio Eliminado", `El servicio "${planName}" fue eliminado correctamente.`);
        } catch (err: any) {
          showError("Error al Eliminar", err?.message || "No se pudo eliminar el servicio.");
        }
      },
      "Eliminar"
    );
  };

  // Limpiar / Eliminar todos los servicios de un cliente
  const handlePurgeAllClientServices = (clientId: string, clientName: string, count: number) => {
    showConfirm(
      "¿Eliminar Todos los Servicios?",
      `¿Estás seguro de eliminar los ${count} servicio(s) de ${clientName}? Se retirarán por completo de la recurrencia y se limpiarán los cobros pendientes.`,
      async () => {
        try {
          const clientSvcs = clientServices.filter((s) => s.clientId === clientId);
          for (const s of clientSvcs) {
            await deleteClientService(s.id);
          }
          showSuccess("Servicios Eliminados", `Se eliminaron ${clientSvcs.length} servicios de ${clientName}.`);
        } catch (err: any) {
          showError("Error al Eliminar", err?.message || "No se pudieron eliminar los servicios.");
        }
      },
      "Eliminar Todos"
    );
  };

  // Toggle service billable status
  const handleToggleBillable = async (svc: ClientService) => {
    const excluded = isServiceBillable(svc, periodKey);
    try {
      await setServiceBillingExclusion(svc.id, periodKey, excluded);
      showSuccess(excluded ? "Período excluido" : "Período facturable", `Se actualizó ${svc.planName} para ${periodKey}.`);
    } catch (error) {
      showError("Error", error instanceof Error ? error.message : "No se pudo actualizar la facturabilidad del servicio.");
    }
  };

  // WhatsApp 1-click reminder
  const handleNotifyWhatsApp = async (client: Client, svc: ClientService) => {
    const rawPhone = (client.phone || "").replace(/\D/g, "");
    const cleanPhone = rawPhone.startsWith("0")
      ? `593${rawPhone.slice(1)}`
      : rawPhone.startsWith("593")
      ? rawPhone
      : `593${rawPhone}`;

    const indefinite = isServiceIndefinite(svc);
    const price = (svc.customPrice ?? svc.basePrice ?? 0).toFixed(2);
    const freq = svc.billingFrequency === "anual" ? "anual" : svc.billingFrequency || "mensual";
    const due = svc.nextRenewalDate ? formatDateEC(svc.nextRenewalDate) : `${selectedMonth} ${selectedYear}`;

    const text = indefinite
      ? `Hola *${client.businessName}*, le saludamos de *Control Inntel*. Le recordamos que su servicio continuo *${svc.planName}* (ciclo ${freq} - $${price} + IVA) tiene programado su próximo ciclo de facturación el *${due}*.`
      : `Hola *${client.businessName}*, le saludamos de *Control Inntel*. Le recordamos que su servicio *${svc.planName}* (ciclo ${freq} - $${price} + IVA) tiene fecha de renovación el *${due}*. Por favor confírmenos su renovación para mantener activo el servicio.`;

    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`, "_blank");
    await updateClientService(svc.id, {
      lastNotificationPreparedAt: getEcuadorDate(),
    });
  };

  // Email 1-click reminder
  const handleNotifyEmail = async (client: Client, svc: ClientService) => {
    const indefinite = isServiceIndefinite(svc);
    const price = (svc.customPrice ?? svc.basePrice ?? 0).toFixed(2);
    const freq = svc.billingFrequency === "anual" ? "Anual" : "Mensual";
    const due = svc.nextRenewalDate ? formatDateEC(svc.nextRenewalDate) : `${selectedMonth} ${selectedYear}`;

    const subject = indefinite
      ? `Aviso de Próximo Ciclo de Facturación (${freq}) - ${svc.planName}`
      : `Aviso de Renovación de Servicio (${freq}) - ${svc.planName}`;
    const body = indefinite
      ? `Estimado(a) ${client.businessName},\n\nLe informamos que su servicio continuo "${svc.planName}" (${freq} - $${price} USD + IVA, vigencia indefinida sin caducidad) tiene programado su próximo ciclo de facturación para el ${due}.\n\nQuedamos atentos a cualquier consulta.\n\nAtentamente,\nÁrea de Facturación`
      : `Estimado(a) ${client.businessName},\n\nLe informamos que su servicio contratado "${svc.planName}" (${freq} - $${price} USD + IVA) registra fecha de renovación para el ${due}.\n\nAgradecemos su confirmación para proceder con la emisión de la factura correspondiente.\n\nAtentamente,\nÁrea de Facturación`;

    window.open(
      `mailto:${client.email || ""}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
      "_self"
    );
    await updateClientService(svc.id, {
      lastNotificationPreparedAt: getEcuadorDate(),
    });
  };

  const viewSelector = (
    <div role="group" aria-label="Vistas de recurrentes" className="flex flex-wrap items-center gap-1.5 rounded-xl bg-slate-100 p-1">
      {RECURRING_VIEWS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={subView === id}
          onClick={() => setSubView(id)}
          className={`flex cursor-pointer items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
            subView === id ? "bg-white text-[#004ac6] shadow-2xs" : "text-slate-600 hover:text-slate-900"
          }`}
        >
          <Icon aria-hidden="true" className="size-3.5" />
          <span>{label}</span>
          {id === "renovaciones" && summaryStats.dueSoonCount > 0 && (
            <Badge className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-amber-500 text-white">
              {summaryStats.dueSoonCount}
            </Badge>
          )}
        </button>
      ))}
    </div>
  );

  if (subView === "control") {
    return (
      <div className="space-y-5">
        <div className="flex rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">{viewSelector}</div>
        <RecurringScheduleControl clients={clients} services={clientServices} refresh={refresh} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-4 py-2.5 text-xs text-slate-700">
        <span>
          <strong>Prepago</strong> se emite al iniciar su ciclo y <strong>Postpago</strong> al finalizarlo (ej. el ciclo de diciembre se emite el 01/01/2027).
        </span>
        {clientFilter && (
          <Link href="/ventas?sub=recurrentes" className="font-bold text-[#004ac6] hover:underline">
            Ver todos los clientes
          </Link>
        )}
      </div>

      {/* Top Bar: Selector de Vista + Periodo + Frecuencia */}
      <div className="bg-white rounded-xl border border-slate-200 p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
        {viewSelector}

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs">
            <Calendar className="w-3.5 h-3.5 text-[#004ac6]" />
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="bg-transparent font-bold text-slate-800 focus:outline-hidden cursor-pointer"
            >
              {MONTHS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="bg-transparent font-mono font-bold text-slate-800 focus:outline-hidden cursor-pointer"
            >
              {Array.from({ length: Math.max(todayYear + 1, selectedYear) - 2019 }, (_, index) => 2020 + index).map(
                (yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                )
              )}
            </select>
          </div>

          <select
            value={frequencyFilter}
            onChange={(e) => setFrequencyFilter(e.target.value as any)}
            className="bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-bold text-slate-700 cursor-pointer"
          >
            <option value="todos">Frecuencia: Todas</option>
            <option value="mensual">Mensual</option>
            <option value="trimestral">Trimestral</option>
            <option value="semestral">Semestral</option>
            <option value="anual">Anual</option>
          </select>

          {subView === "lote" && (
            <button
              type="button"
              disabled={emittingBatch || summaryStats.dueNowServices <= 0}
              onClick={handleEmitBatch}
              title={
                summaryStats.dueNowServices > 0
                  ? `Emitir los ${summaryStats.dueNowServices} servicio(s) pendientes hasta hoy`
                  : "No hay cobros pendientes hasta hoy; los servicios futuros se emitirán en su fecha"
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#004ac6] hover:bg-[#003da6] disabled:opacity-40 text-white rounded-lg text-xs font-bold shadow-xs transition cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {emittingBatch
                  ? `Emitiendo ${batchProgress}`
                  : summaryStats.dueNowServices > 0
                  ? `Facturar Pendientes (${summaryStats.dueNowServices})`
                  : "Al día (0 pendientes hoy)"}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Lotes pendientes si existen */}
      {savedRuns.length > 0 && (
        <div className="rounded-lg border bg-white p-3 space-y-2" aria-label="Lotes pendientes">
          <p className="text-sm font-semibold">Lotes guardados pendientes de completar</p>
          {savedRuns.map((run) => (
            <button
              key={run.id}
              disabled={emittingBatch}
              onClick={() => {
                void resumeBillingRun(run);
              }}
              className="block text-sm text-blue-700 underline disabled:opacity-50"
            >
              Reanudar lote {run.id.slice(0, 8)} ·{" "}
              {run.units.filter((unit) => unit.status === "completed").length}/{run.units.length} confirmados
            </button>
          ))}
        </div>
      )}

      {/* KPI Strip ligero y directo */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-white p-3 rounded-xl border border-slate-200">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Clientes del mes</span>
          <span className="text-lg font-black text-slate-900 font-mono">{summaryStats.totalClients}</span>
          <span className="text-[10px] text-slate-500 block mt-0.5">
            {summaryStats.issuedServices} servicio(s) ya facturados
          </span>
        </div>

        <div
          className={`bg-white p-3 rounded-xl border ${
            summaryStats.dueNowServices > 0 ? "border-amber-200 bg-amber-50/30" : "border-emerald-200 bg-emerald-50/30"
          }`}
        >
          <span
            className={`text-[10px] font-bold uppercase tracking-wider block ${
              summaryStats.dueNowServices > 0 ? "text-amber-700" : "text-emerald-700"
            }`}
          >
            Pendientes hoy
          </span>
          <span
            className={`text-lg font-black font-mono ${
              summaryStats.dueNowServices > 0 ? "text-amber-700" : "text-emerald-700"
            }`}
          >
            {summaryStats.dueNowServices}
          </span>
          <span className="text-[10px] text-slate-500 block mt-0.5">Exigibles hasta hoy</span>
        </div>

        <div className="bg-white p-3 rounded-xl border border-sky-200 bg-sky-50/30">
          <span className="text-[10px] font-bold uppercase tracking-wider text-sky-700 block">Programados</span>
          <span className="text-lg font-black text-sky-700 font-mono">{summaryStats.scheduledFutureServices}</span>
          <span className="text-[10px] text-slate-500 block mt-0.5">Se emiten en su fecha de corte</span>
        </div>

        <div className="bg-white p-3 rounded-xl border border-blue-200 bg-blue-50/30">
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#004ac6] block">Exigible hoy</span>
          <span className="text-lg font-black text-[#004ac6] font-mono">${summaryStats.dueNowAmount.toFixed(2)}</span>
          {summaryStats.scheduledFutureAmount > 0 && (
            <span className="text-[10px] text-slate-500 block mt-0.5 font-mono">
              Programado: ${summaryStats.scheduledFutureAmount.toFixed(2)}
            </span>
          )}
        </div>
      </div>

      {/* Buscador + Filtros rápidos */}
      <div className="bg-white rounded-xl border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            placeholder="Buscar cliente, RUC o servicio..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full text-xs pl-9 pr-3 py-2 rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:outline-hidden focus:ring-1 focus:ring-[#004ac6]"
          />
        </div>

        {subView === "lote" && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "todos", label: `Todos (${summaryStats.totalClients})` },
                { id: "pendiente", label: `Pendientes hoy (${summaryStats.pendienteClients})` },
                { id: "programado", label: `Programados (${summaryStats.programadoClients})` },
                { id: "facturado", label: `Facturados (${summaryStats.facturadosClients})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setLoteStatusFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  loteStatusFilter === f.id
                    ? "bg-[#004ac6] text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}

        {subView === "renovaciones" && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "todos", label: "Todos" },
                { id: "por_renovar", label: "Por Renovar" },
                { id: "no_facturados", label: "Excluidos" },
                { id: "inactivos", label: "Inactivos" },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setRenewalFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  renewalFilter === f.id
                    ? "bg-[#004ac6] text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* SUB-VISTA 1: FACTURACIÓN RECURRENTE POR CLIENTE (6 COLUMNAS CLARAS)       */}
      {/* ========================================================================= */}
      {subView === "lote" && (
        <div className="bg-white rounded-xl border border-[#e2e8f0] overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="table-fixed w-full min-w-[860px] text-left text-xs border-collapse">
              <thead className="bg-[#f8f9ff] text-[#004ac6] font-bold text-[11px] uppercase tracking-wider border-b border-[#e2e8f0]">
                <tr>
                  <th className="py-3 px-4 w-[27%]">Cliente / Servicio</th>
                  <th className="py-3 px-3 w-[19%]">Ciclo y Período</th>
                  <th className="py-3 px-3 w-[16%]">Emisión / Renovación</th>
                  <th className="py-3 px-3 text-center w-[13%]">Estado</th>
                  <th className="py-3 px-3 text-right w-[10%]">Total Ciclo</th>
                  <th className="py-3 px-4 text-right w-[15%]">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLoteRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-400">
                      No hay clientes que coincidan con el filtro seleccionado.
                    </td>
                  </tr>
                ) : (
                  lotePage.rows.map((row) => {
                    const isExpanded = expandedClientId === row.client.id;
                    const displayAmount = row.rowState === "facturado" ? row.issuedTotal : row.total;
                    const displayIva = row.rowState === "facturado" ? row.issuedIva : row.iva;

                    return (
                      <React.Fragment key={row.client.id}>
                        <tr className="hover:bg-slate-50/70 transition">
                          {/* 1. Cliente y resumen de servicios */}
                          <td className="py-3 px-4">
                            <div className="ui-emphasis font-bold text-slate-900 truncate" title={row.client.businessName}>
                              {row.client.businessName}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 truncate">
                              <span className="font-mono">{row.client.identificationNumber}</span>
                              <span>·</span>
                              <span className="truncate text-slate-600" title={row.serviceSummary}>
                                {row.serviceSummary}
                              </span>
                            </div>
                          </td>

                          {/* 2. Ciclo, modalidad y rango exacto del período */}
                          <td className="py-3 px-3">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="font-semibold text-slate-700">{row.freqLabel}</span>
                              <Badge
                                className={`px-1.5 py-0.2 rounded text-[9px] font-black uppercase border ${
                                  row.modalityLabel === "PREPAGO"
                                    ? "bg-cyan-50 text-cyan-800 border-cyan-200"
                                    : row.modalityLabel === "POSTPAGO"
                                    ? "bg-purple-50 text-purple-800 border-purple-200"
                                    : "bg-slate-100 text-slate-700 border-slate-200"
                                }`}
                              >
                                {row.modalityLabel}
                              </Badge>
                            </div>
                            <div className="mt-0.5 text-[11px] font-mono text-slate-500 truncate" title={`Período del ciclo: ${row.periodRangeLabel}`}>
                              {row.periodRangeLabel}
                            </div>
                          </td>

                          {/* 3. Fecha exacta de próxima emisión o renovación */}
                          <td className="py-3 px-3">
                            <div className="font-mono font-bold text-slate-900 tabular-nums">{row.keyDateLabel}</div>
                            {row.keyDateSubtext && (
                              <div
                                className={`mt-0.5 text-[11px] truncate ${
                                  row.keyDateTone === "rose"
                                    ? "font-semibold text-rose-600"
                                    : row.keyDateTone === "amber"
                                    ? "font-semibold text-amber-700"
                                    : row.keyDateTone === "emerald"
                                    ? "text-emerald-700"
                                    : "text-slate-500"
                                }`}
                              >
                                {row.keyDateSubtext}
                              </div>
                            )}
                          </td>

                          {/* 4. Estado único y claro (solo 4 estados) */}
                          <td className="py-3 px-3 text-center">
                            {row.rowState === "facturado" ? (
                              <div className="inline-flex flex-col items-center gap-0.5">
                                <Badge
                                  status="facturado"
                                  className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 border border-emerald-200"
                                >
                                  Facturado
                                </Badge>
                                {row.services.length > 1 && (
                                  <span className="text-[10px] text-slate-400">
                                    {row.issuedCount} de {row.services.length}
                                  </span>
                                )}
                              </div>
                            ) : row.rowState === "programado" ? (
                              <div className="inline-flex flex-col items-center gap-0.5">
                                <Badge
                                  status="programado"
                                  className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-sky-50 text-sky-700 border border-sky-200"
                                >
                                  Programado
                                </Badge>
                                {row.issuedCount > 0 && (
                                  <span className="text-[10px] text-emerald-700">
                                    +{row.issuedCount} ya facturado
                                  </span>
                                )}
                              </div>
                            ) : row.rowState === "pendiente" ? (
                              <div className="inline-flex flex-col items-center gap-0.5">
                                <Badge
                                  status="pendiente"
                                  className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-amber-50 text-amber-800 border border-amber-200"
                                >
                                  Pendiente
                                </Badge>
                                {row.services.length > 1 && (
                                  <span className="text-[10px] text-amber-700">
                                    {row.dueNowCount} por emitir
                                  </span>
                                )}
                              </div>
                            ) : (
                              <Badge className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-slate-100 text-slate-500 border border-slate-200">
                                Excluido
                              </Badge>
                            )}
                          </td>

                          {/* 5. Total del ciclo limpio (muestra monto real incluso cuando ya fue facturado) */}
                          <td className="py-3 px-3 text-right tabular-nums">
                            <div
                              className={`font-mono font-bold text-sm ${
                                row.rowState === "facturado" ? "text-slate-600" : "text-slate-900"
                              }`}
                            >
                              ${displayAmount.toFixed(2)}
                            </div>
                            {displayIva > 0 ? (
                              <div className="text-[10px] font-mono text-slate-400">IVA ${displayIva.toFixed(2)}</div>
                            ) : row.rowState === "facturado" ? (
                              <div className="text-[10px] text-emerald-700">Pagado / Emitido</div>
                            ) : null}
                          </td>

                          {/* 6. Acciones compactas sin desbordes */}
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setExpandedClientId(isExpanded ? null : row.client.id)}
                                className="px-2 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                title="Ver detalle de servicios de este cliente"
                              >
                                <span>({row.services.length})</span>
                                {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                              </button>

                              {row.rowState !== "facturado" && row.billableServices.length > 0 && (
                                <button
                                  type="button"
                                  disabled={emittingBatch || emittingClientId === row.client.id}
                                  onClick={() => handleEmitClientInvoice(row.client.id, row.client.businessName)}
                                  title={
                                    row.rowState === "programado" && row.nextIssueDate
                                      ? `Programado para el ${formatDateEC(row.nextIssueDate)}. Clic solo si deseas adelantar la emisión.`
                                      : "Generar Nota de Venta de este ciclo"
                                  }
                                  className={`px-2.5 py-1 rounded-lg disabled:opacity-40 font-bold text-[11px] transition cursor-pointer ${
                                    row.rowState === "programado"
                                      ? "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                      : "bg-[#004ac6] hover:bg-[#003da6] text-white"
                                  }`}
                                >
                                  {emittingClientId === row.client.id
                                    ? "Emitiendo..."
                                    : row.rowState === "programado"
                                    ? "Anticipar"
                                    : row.canReissue
                                    ? "Reemitir"
                                    : "Emitir"}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {/* Desplegable limpio de servicios individuales del cliente */}
                        {isExpanded && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={6} className="p-3 px-5 border-b border-slate-200">
                              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
                                <div className="flex items-center justify-between px-4 py-2 bg-slate-50 border-b border-slate-200">
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold text-slate-800 text-xs">
                                      Servicios de {row.client.businessName} ({row.services.length})
                                    </span>
                                  </div>
                                  {row.services.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handlePurgeAllClientServices(
                                          row.client.id,
                                          row.client.businessName,
                                          row.services.length
                                        )
                                      }
                                      className="text-[11px] text-rose-600 hover:text-rose-700 hover:bg-rose-50 px-2.5 py-1 rounded-lg font-bold inline-flex items-center gap-1 border border-rose-200 transition cursor-pointer"
                                      title="Eliminar todos los servicios recurrentes acumulados de este cliente"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      <span>Eliminar Todos los Servicios</span>
                                    </button>
                                  )}
                                </div>
                                <table className="w-full text-left text-xs">
                                  <thead className="text-[10px] uppercase text-slate-400 bg-slate-50/60 border-b border-slate-100">
                                    <tr>
                                      <th className="py-2 px-4">Servicio y Período</th>
                                      <th className="py-2 px-3">Modalidad</th>
                                      <th className="py-2 px-3">Emisión / Renovación</th>
                                      <th className="py-2 px-3 text-center">Estado Servicio</th>
                                      <th className="py-2 px-3 text-center">Cobrar Mes</th>
                                      <th className="py-2 px-4 text-right">Tarifa Base</th>
                                      <th className="py-2 px-3 text-center">Acciones</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {row.services.map((svc) => {
                                      const billable = isServiceBillable(svc, periodKey);
                                      const price = svc.customPrice ?? svc.basePrice ?? 0;
                                      const svcPlan = row.servicePlanById.get(svc.id);
                                      const todayDate = getEcuadorDate();
                                      const activePlan = svcPlan?.plan.eligible
                                        ? svcPlan.plan
                                        : svcPlan?.referencePlan.eligible
                                        ? svcPlan.referencePlan
                                        : undefined;
                                      const svcRange = activePlan
                                        ? formatCompactPeriodRange(activePlan.billingStart, activePlan.periodEnd)
                                        : "";
                                      const svcIssueDate = svcPlan?.plan.eligible ? svcPlan.plan.issueDate : undefined;
                                      const svcDaysLeft = svcIssueDate
                                        ? diffInCalendarDays(todayDate, svcIssueDate)
                                        : undefined;

                                      return (
                                        <tr key={svc.id} className="hover:bg-slate-50/60 transition">
                                          <td className="py-2.5 px-4">
                                            <div className="ui-emphasis font-bold text-slate-800">{svc.planName}</div>
                                            {svcRange && (
                                              <div className="text-[11px] font-mono text-slate-500">
                                                Período: {svcRange}
                                              </div>
                                            )}
                                            {svcPlan?.issued ? (
                                              <div className="text-[11px] font-medium text-emerald-700">
                                                Facturado{svcPlan.docNumber ? ` (${svcPlan.docNumber})` : ""}
                                              </div>
                                            ) : !svcPlan?.plan.eligible ? (
                                              row.exclusionReasons
                                                .filter((reason) => reason.id === svc.id)
                                                .map((reason) => (
                                                  <div key={reason.id} className="text-[11px] text-amber-800">
                                                    {reason.reason}
                                                  </div>
                                                ))
                                            ) : null}
                                          </td>

                                          <td className="py-2.5 px-3">
                                            <div className="flex items-center gap-1.5">
                                              <Badge
                                                className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase border ${
                                                  svc.billingType === "prepago"
                                                    ? "bg-cyan-50 text-cyan-800 border-cyan-200"
                                                    : "bg-purple-50 text-purple-800 border-purple-200"
                                                }`}
                                              >
                                                {svc.billingType === "prepago" ? "PREPAGO" : "POSTPAGO"}
                                              </Badge>
                                              <span className="capitalize text-[11px] text-slate-600">
                                                {svc.billingFrequency || "mensual"}
                                              </span>
                                            </div>
                                            <span className="text-[10px] text-slate-400 block font-mono mt-0.5">
                                              Corte día {svc.billingDay ?? 1}
                                            </span>
                                          </td>

                                          <td className="py-2.5 px-3">
                                            {svcPlan?.issued ? (
                                              <>
                                                <div className="font-mono font-semibold text-slate-800">
                                                  {svc.nextRenewalDate ? formatDateEC(svc.nextRenewalDate) : "—"}
                                                </div>
                                                <div className="text-[10px] text-emerald-700">
                                                  {isServiceIndefinite(svc) ? "Próximo ciclo (sin caducidad)" : "Próxima renovación"}
                                                </div>
                                              </>
                                            ) : svcIssueDate ? (
                                              <>
                                                <div className="font-mono font-semibold text-slate-800">
                                                  {formatDateEC(svcIssueDate)}
                                                </div>
                                                <div
                                                  className={`text-[10px] ${
                                                    (svcDaysLeft ?? 0) <= 0 ? "text-amber-700 font-semibold" : "text-sky-700"
                                                  }`}
                                                >
                                                  {(svcDaysLeft ?? 0) < 0
                                                    ? `Atrasado ${Math.abs(svcDaysLeft!)}d`
                                                    : svcDaysLeft === 0
                                                    ? "Se emite hoy"
                                                    : `Se emite en ${svcDaysLeft} días`}
                                                </div>
                                              </>
                                            ) : (
                                              <span className="font-mono text-slate-400">
                                                {svc.nextRenewalDate ? formatDateEC(svc.nextRenewalDate) : "—"}
                                              </span>
                                            )}
                                          </td>

                                          <td className="py-2.5 px-3 text-center">
                                            <select
                                              value={svc.status}
                                              onChange={(e) => {
                                                const st = e.target.value as ServiceStatus;
                                                updateClientService(svc.id, { status: st });
                                              }}
                                              className="border border-slate-200 rounded px-2 py-0.5 text-[11px] font-bold uppercase bg-white cursor-pointer"
                                            >
                                              <option value="activo">ACTIVO</option>
                                              <option value="por_renovar">POR RENOVAR</option>
                                              <option value="inactivo">INACTIVO</option>
                                              <option value="suspendido">SUSPENDIDO</option>
                                            </select>
                                          </td>

                                          <td className="py-2.5 px-3 text-center">
                                            <button
                                              type="button"
                                              onClick={() => handleToggleBillable(svc)}
                                              disabled={svc.status !== "activo"}
                                              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border cursor-pointer ${
                                                billable
                                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                                  : "bg-slate-100 text-slate-600 border-slate-300"
                                              }`}
                                            >
                                              {billable ? "Sí" : "No"}
                                            </button>
                                          </td>

                                          <td className="py-2.5 px-4 text-right font-mono font-bold tabular-nums">
                                            ${price.toFixed(2)}
                                          </td>

                                          <td className="py-2.5 px-3 text-center">
                                            <ActionIconButton
                                              action="delete"
                                              type="button"
                                              onClick={() =>
                                                handleDeleteService(svc.id, svc.planName, row.client.businessName)
                                              }
                                              title="Eliminar este servicio recurrente"
                                            />
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <DocumentTablePagination {...lotePage.controls} />
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-VISTA 2: RENOVACIONES Y VIGENCIA POR SERVICIO                         */}
      {/* ========================================================================= */}
      {subView === "renovaciones" && (
        <div className="bg-white rounded-xl border border-[#e2e8f0] overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="table-fixed w-full min-w-[920px] text-left text-xs border-collapse">
              <thead className="bg-[#f8f9ff] text-[#004ac6] font-bold text-[11px] uppercase tracking-wider border-b border-[#e2e8f0]">
                <tr>
                  <th className="py-3 px-4 w-[23%]">Cliente</th>
                  <th className="py-3 px-4 w-[21%]">Servicio</th>
                  <th className="py-3 px-3 w-[13%]">Ciclo</th>
                  <th className="py-3 px-3 w-[16%]">Próx. Ciclo / Vigencia</th>
                  <th className="py-3 px-3 text-center w-[10%]">Estado</th>
                  <th className="py-3 px-3 text-right w-[8%]">Tarifa</th>
                  <th className="py-3 px-4 text-right w-[9%]">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {enrichedServices.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400">
                      No hay servicios que coincidan con el filtro seleccionado.
                    </td>
                  </tr>
                ) : (
                  renewalsPage.rows.map(({ svc, client, renewal, isBillable }) => {
                    if (!client) return null;
                    const price = svc.customPrice ?? svc.basePrice ?? 0;

                    return (
                      <tr
                        key={svc.id}
                        className={`transition ${
                          isBillable ? "hover:bg-slate-50/70" : "bg-slate-50/60 text-slate-500"
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="ui-emphasis font-bold text-slate-900 truncate" title={client.businessName}>
                            {client.businessName}
                          </div>
                          <div className="text-[10px] text-slate-500 font-mono truncate">
                            {client.identificationNumber}
                          </div>
                        </td>

                        <td className="py-3 px-4">
                          <div className="ui-emphasis font-bold text-slate-800 truncate" title={svc.planName}>
                            {svc.planName}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                            <span className="font-semibold uppercase">
                              {svc.billingType === "prepago" ? "Prepago" : "Postpago"}
                            </span>
                            <span>·</span>
                            {isServiceIndefinite(svc) ? (
                              <span className="font-semibold text-emerald-700">Sin caducidad</span>
                            ) : svc.contractEndDate ? (
                              <span className="text-slate-600">Vigencia: {formatDateEC(svc.contractEndDate)}</span>
                            ) : (
                              <span className="text-slate-500">Ciclo renovable</span>
                            )}
                            {svc.lastBilledPeriod && (
                              <>
                                <span>·</span>
                                <span className="text-emerald-700">
                                  Últ. facturado: {formatShortMonthYearEs(svc.lastBilledPeriod)}
                                </span>
                              </>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <select
                            value={svc.billingFrequency || "mensual"}
                            onChange={(e) =>
                              updateClientService(svc.id, {
                                billingFrequency: e.target.value as ServiceBillingFrequency,
                              })
                            }
                            className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-700 cursor-pointer w-full"
                          >
                            <option value="mensual">Mensual</option>
                            <option value="trimestral">Trimestral</option>
                            <option value="semestral">Semestral</option>
                            <option value="anual">Anual</option>
                          </select>
                        </td>

                        <td className="py-3 px-3">
                          <div className="flex flex-col gap-1">
                            <input
                              type="date"
                              value={svc.nextRenewalDate || ""}
                              onChange={(e) => updateClientService(svc.id, { nextRenewalDate: e.target.value })}
                              className="bg-white border border-slate-200 rounded px-2 py-0.5 text-[11px] font-mono text-slate-800 w-32"
                            />
                            <Badge
                              className={`px-2 py-0.5 rounded text-[10px] font-bold w-fit ${
                                renewal.tone === "rose"
                                  ? "bg-rose-50 text-rose-700 border border-rose-200"
                                  : renewal.tone === "amber"
                                  ? "bg-amber-50 text-amber-700 border border-amber-200"
                                  : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              }`}
                            >
                              {renewal.label}
                            </Badge>
                          </div>
                        </td>

                        <td className="py-3 px-3 text-center">
                          <select
                            value={svc.status}
                            onChange={(e) => {
                              const st = e.target.value as ServiceStatus;
                              updateClientService(svc.id, { status: st });
                            }}
                            className={`rounded-lg px-2 py-1 text-[10px] font-bold uppercase border cursor-pointer ${
                              svc.status === "activo"
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : svc.status === "por_renovar"
                                ? "bg-amber-50 text-amber-700 border-amber-200"
                                : "bg-slate-100 text-slate-600 border-slate-300"
                            }`}
                          >
                            <option value="activo">ACTIVO</option>
                            <option value="por_renovar">POR RENOVAR</option>
                            <option value="inactivo">INACTIVO</option>
                            <option value="suspendido">SUSPENDIDO</option>
                          </select>
                        </td>

                        <td className="py-3 px-3 text-right font-mono font-bold text-slate-800 tabular-nums">
                          ${price.toFixed(2)}
                        </td>

                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleNotifyWhatsApp(client, svc)}
                              className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg transition cursor-pointer"
                              title="Avisar por WhatsApp"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => handleNotifyEmail(client, svc)}
                              className="p-1.5 text-[#004ac6] hover:bg-blue-50 rounded-lg transition cursor-pointer"
                              title="Avisar por Correo Electrónico"
                            >
                              <Mail className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={async () => {
                                await renewClientService(svc.id);
                                showSuccess(
                                  "Servicio Renovado",
                                  `Se renovó "${svc.planName}" de ${client.businessName} para el siguiente periodo.`
                                );
                              }}
                              className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded-lg transition cursor-pointer"
                              title="Renovar y avanzar fecha al próximo ciclo"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                            </button>

                            <ActionIconButton
                              action="delete"
                              type="button"
                              onClick={() => handleDeleteService(svc.id, svc.planName, client.businessName)}
                              title="Eliminar este servicio recurrente"
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <DocumentTablePagination {...renewalsPage.controls} />
        </div>
      )}
    </div>
  );
}
