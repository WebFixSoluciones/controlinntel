"use client";

import { createSearchMatcher } from "@/lib/search";
import { clientSearchFields } from "@/lib/client-search";
import { ActionIconButton } from "@/components/ui/ActionIconButton";

import React, { useState, useMemo, useEffect } from "react";
import { useApp } from "@/lib/state";
import { calculateLines, formatShortMonthYearEs, getServiceRenewalStatus, isServiceBillable, planManualServicePeriod } from "@/lib/commercial-core";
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
  SlidersHorizontal,
  Trash2,
  ClipboardList,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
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

  // Period selection
  const params = useSearchParams();
  const [todayYear, todayMonth] = getEcuadorDate().split("-").map(Number);
  const requestedPeriod = params.get("periodo") || "";
  const [requestedYear, requestedMonth] = /^20\d{2}-(0[1-9]|1[0-2])$/.test(requestedPeriod)
    ? requestedPeriod.split("-").map(Number) : [todayYear, todayMonth];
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
  const loadRuns = async () => setSavedRuns((await api<{ runs: { id: string; units: { index: number; status: string }[] }[] }>("/api/commercial")).runs);
  useEffect(() => { void loadRuns().catch(() => {}); }, []);

  // Filter for Renovaciones tab
  const [renewalFilter, setRenewalFilter] = useState<
    "por_renovar" | "no_facturados" | "inactivos" | "todos"
  >("todos");

  const selectedMonthNum = Math.max(1, MONTHS.indexOf(selectedMonth) + 1);
  const periodKey = `${selectedYear}-${String(selectedMonthNum).padStart(2, "0")}`;
  const periodDocuments = useMemo(() => {
    const byService = new Map<string, { issued: boolean; cancelled: boolean }>();
    const cancelledIds = new Set<string>();
    for (const invoice of billingInvoices) {
      if (invoice.documentType !== "nota_venta" || invoice.status === "borrador") continue;
      const cancelled = invoice.status === "anulada";
      if (cancelled) cancelledIds.add(invoice.id);
      for (const item of invoice.items || []) {
        if (!item.serviceId || item.periodStart?.slice(0, 7) !== periodKey) continue;
        const evidence = byService.get(item.serviceId) || { issued: false, cancelled: false };
        byService.set(item.serviceId, { issued: evidence.issued || !cancelled, cancelled: evidence.cancelled || cancelled });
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

    return clients
      .filter(client => client.status === "activo" && (!clientFilter || client.id === clientFilter))
      .map((client) => {
        const allClientServices = clientServices.filter(
          (s) => s.clientId === client.id && s.status !== "retirado" && (!serviceFilter.size || serviceFilter.has(s.id))
        );
        if (allClientServices.length === 0) return null;

        // Filter services by selected frequency if needed
        const matchingFreqServices = allClientServices.filter((s) => {
          const freq = s.billingFrequency || "mensual";
          return frequencyFilter === "todos" || freq === frequencyFilter;
        });

        if (matchingFreqServices.length === 0) return null;

        const plans = matchingFreqServices.map(rawService => {
          const product = rawService.ivaRate === undefined || rawService.ivaRate === null
            ? inventoryProducts.find(p => p.id === (rawService.inventoryProductId || rawService.planId))
            : undefined;
          const service = product && product.ivaRate !== undefined
            ? { ...rawService, ivaRate: Number(product.ivaRate) }
            : rawService;
          const evidence = periodDocuments.byService.get(service.id);
          const legacyBilled = service.lastBilledPeriod === periodKey || (service.billingFrequency === "anual" && service.lastBilledPeriod === String(selectedYear));
          const legacyInvoiceId = service.lastBilledInvoiceId || service.saleInvoiceId;
          const cancelled = Boolean(evidence?.cancelled || legacyBilled && legacyInvoiceId && periodDocuments.cancelledIds.has(legacyInvoiceId));
          const issued = Boolean(evidence?.issued || legacyBilled && !cancelled);
          return { service, plan: planManualServicePeriod(service, selectedMonthNum, selectedYear), issued, cancelled };
        });
        const today = getEcuadorDate();
        const available = plans.filter(({ plan, issued }) => plan.eligible && !issued);
        const dueNowPlans = available.filter(({ plan }) => plan.eligible && plan.issueDate <= today);
        const scheduledFuturePlans = available.filter(({ plan }) => plan.eligible && plan.issueDate > today);
        const billableServices = available.map(p => p.service);
        const dueNowServices = dueNowPlans.map(p => p.service);
        const nonBillableServices = matchingFreqServices.filter(service => !billableServices.some(s => s.id === service.id));
        const eligibleLines = available.flatMap(({ plan }) => plan.eligible ? [plan.line] : []);
        const dueNowLines = dueNowPlans.flatMap(({ plan }) => plan.eligible ? [plan.line] : []);
        const scheduledFutureLines = scheduledFuturePlans.flatMap(({ plan }) => plan.eligible ? [plan.line] : []);
        const calculated = eligibleLines.length ? calculateLines(eligibleLines) : { subtotal: 0, ivaTotal: 0, total: 0 };
        const dueNowTotal = dueNowLines.length ? calculateLines(dueNowLines).total : 0;
        const scheduledFutureTotal = scheduledFutureLines.length ? calculateLines(scheduledFutureLines).total : 0;
        const subtotal = calculated.subtotal, iva = calculated.ivaTotal, total = calculated.total;
        const relevantPlans = plans.filter(({ plan, issued }) => plan.eligible || issued);
        const alreadyBilledInPeriod = relevantPlans.length > 0 && relevantPlans.every(plan => plan.issued);
        const anyIssuedInPeriod = plans.some(plan => plan.issued);
        const hasPriorEmission = matchingFreqServices.some(s => Boolean(s.lastBilledPeriod));
        const nextIssueDate = scheduledFuturePlans
          .map(({ plan }) => (plan.eligible ? plan.issueDate : ""))
          .filter(Boolean)
          .sort()[0];
        const daysUntilNextIssue = nextIssueDate ? diffInCalendarDays(today, nextIssueDate) : undefined;
        const nextRenewalDate = matchingFreqServices
          .map((s) => s.nextRenewalDate || "")
          .filter(Boolean)
          .sort()[0];
        const daysUntilNextRenewal = nextRenewalDate ? diffInCalendarDays(today, nextRenewalDate) : undefined;
        const servicePlanById = new Map(plans.map((entry) => [entry.service.id, entry]));

        const freqLabels: Record<string, string> = { mensual: "Mensual", trimestral: "Trimestral", semestral: "Semestral", anual: "Anual" };
        const distinctFreqs = [...new Set(matchingFreqServices.map((s) => freqLabels[s.billingFrequency || "mensual"] || "Mensual"))];
        const freqLabel = distinctFreqs.join(" / ") || "Mensual";

        const hasPrepago = matchingFreqServices.some((s) => s.billingType === "prepago");
        const hasPostpago = matchingFreqServices.some((s) => s.billingType === "pospago" || s.billingType === "postpago");
        const modalityLabel = hasPrepago && hasPostpago ? "Prepago/Post" : hasPrepago ? "Prepago" : "Postpago";
        const billingDay = matchingFreqServices[0]?.billingDay || 1;
        const advanceNoticeDay = matchingFreqServices[0]?.advanceNoticeDay || 26;

        return {
          client,
          services: matchingFreqServices,
          billableServices,
          dueNowServices,
          dueNowCount: dueNowPlans.length,
          scheduledFutureCount: scheduledFuturePlans.length,
          dueNowTotal,
          scheduledFutureTotal,
          nextIssueDate,
          daysUntilNextIssue,
          nextRenewalDate,
          daysUntilNextRenewal,
          anyIssuedInPeriod,
          hasPriorEmission,
          servicePlanById,
          nonBillableServices,
          exclusionReasons: plans.filter(p => !p.plan.eligible || p.issued).map(p => ({ id: p.service.id, name: p.service.planName, reason: p.issued ? "Este período ya tiene una nota vigente." : !p.plan.eligible ? p.plan.reason : "" })),
          subtotal,
          iva,
          total,
          alreadyBilledInPeriod,
          canReissue: available.some(plan => plan.cancelled),
          freqLabel,
          hasPrepago,
          hasPostpago,
          modalityLabel,
          billingDay,
          advanceNoticeDay,
        };
      })
      .filter((row): row is NonNullable<typeof row> => {
        if (!row) return false;
        return matches(...clientSearchFields(row.client), ...row.services.map(service => service.planName));
      });
  }, [clients, clientServices, inventoryProducts, frequencyFilter, searchQuery, clientFilter, requestedServices, periodKey, selectedMonthNum, selectedYear, periodDocuments]);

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
        if (
          frequencyFilter !== "todos" &&
          (item.svc.billingFrequency || "mensual") !== frequencyFilter
        ) {
          return false;
        }
        if (!matches(...clientSearchFields(item.client), item.svc.planName)) return false;
        if (renewalFilter === "por_renovar") {
          return item.client.status === "activo" && (item.svc.status === "activo" || item.svc.status === "por_renovar")
            && (item.renewal.isExpiringSoon || item.svc.status === "por_renovar");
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

  // Summary KPIs
  const summaryStats = useMemo(() => {
    const totalClients = recurringClientsRows.length;
    const totalBillableServices = recurringClientsRows.reduce(
      (sum, r) => sum + r.billableServices.length,
      0
    );
    const dueNowServices = recurringClientsRows.reduce(
      (sum, r) => sum + r.dueNowCount,
      0
    );
    const scheduledFutureServices = recurringClientsRows.reduce(
      (sum, r) => sum + r.scheduledFutureCount,
      0
    );
    const totalNonBillableServices = recurringClientsRows.reduce(
      (sum, r) => sum + r.nonBillableServices.length,
      0
    );
    const totalPendingAmount = recurringClientsRows
      .filter((r) => !r.alreadyBilledInPeriod)
      .reduce((sum, r) => sum + r.total, 0);
    const dueNowAmount = recurringClientsRows
      .filter((r) => !r.alreadyBilledInPeriod)
      .reduce((sum, r) => sum + r.dueNowTotal, 0);
    const scheduledFutureAmount = recurringClientsRows
      .filter((r) => !r.alreadyBilledInPeriod)
      .reduce((sum, r) => sum + r.scheduledFutureTotal, 0);

    const dueSoonCount = clientServices.filter((s) => {
      if ((s.status !== "activo" && s.status !== "por_renovar") || !clients.some(client => client.id === s.clientId && client.status === "activo")) return false;
      const ren = getRenewalStatus(s);
      return ren.isExpiringSoon || s.status === "por_renovar";
    }).length;

    return {
      totalClients,
      totalBillableServices,
      dueNowServices,
      scheduledFutureServices,
      totalNonBillableServices,
      totalPendingAmount: Math.round(totalPendingAmount * 100) / 100,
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
        recurringClientsRows.find(row => row.client.id === clientId)?.billableServices.map(service => service.id)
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
        showError(
          "Sin servicios facturables",
          "El cliente no tiene servicios marcados como Facturables para este ciclo."
        );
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
    let done = run.units.filter(unit => unit.status === "completed").length;
    try {
      for (const unit of run.units.filter(unit => unit.status !== "completed")) {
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
    } finally { setEmittingBatch(false); }
  };

  const handleEmitBatch = async () => {
    // El lote masivo solo emite servicios exigibles hasta hoy (issueDate <= hoy),
    // nunca anticipa servicios pospago o prepago programados para fechas futuras.
    const pending = recurringClientsRows.filter(row => row.dueNowServices.length > 0);
    if (!pending.length) {
      showError("Sin pendientes hoy", "Todos los servicios exigibles hasta hoy ya están emitidos; los demás están programados para su próxima fecha.");
      return;
    }
    try {
      setEmittingBatch(true);
      const run = await startBillingRun(pending.map(row => ({ clientId: row.client.id, month: selectedMonthNum, year: selectedYear,
        serviceIds: row.dueNowServices.map(service => service.id), expectedTotal: row.dueNowTotal })));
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

    const price = (svc.customPrice ?? svc.basePrice ?? 0).toFixed(2);
    const freq = svc.billingFrequency === "anual" ? "anual" : "mensual";
    const due = svc.nextRenewalDate || `${selectedMonth} ${selectedYear}`;

    const text = `Hola *${client.businessName}*, le saludamos de *Control Inntel*. Le recordamos que su servicio *${svc.planName}* (ciclo ${freq} - $${price} + IVA) tiene fecha de renovación el *${due}*. Por favor confírmenos su renovación para mantener activo el servicio.`;

    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`, "_blank");
    await updateClientService(svc.id, {
      lastNotificationPreparedAt: getEcuadorDate(),
    });
  };

  // Email 1-click reminder
  const handleNotifyEmail = async (client: Client, svc: ClientService) => {
    const price = (svc.customPrice ?? svc.basePrice ?? 0).toFixed(2);
    const freq = svc.billingFrequency === "anual" ? "Anual" : "Mensual";
    const due = svc.nextRenewalDate || `${selectedMonth} ${selectedYear}`;

    const subject = `Aviso de Renovación de Servicio (${freq}) - ${svc.planName}`;
    const body = `Estimado(a) ${client.businessName},\n\nLe informamos que su servicio contratado "${svc.planName}" (${freq} - $${price} USD + IVA) registra fecha de renovación para el ${due}.\n\nAgradecemos su confirmación para proceder con la emisión de la factura correspondiente.\n\nAtentamente,\nÁrea de Facturación`;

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
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-slate-700">
        <span>La emisión automática se ejecuta en la fecha de emisión de cada período. Para emitir manualmente, selecciona el mes de inicio del período; puedes anticipar prepago o postpago dentro del contrato. Para notas independientes de otros meses, utiliza Nueva venta.</span>
        {clientFilter && (
          <Link href="/ventas?sub=recurrentes" className="font-bold text-[#004ac6] hover:underline">
            Ver todos los clientes
          </Link>
        )}
      </div>
      {/* Top Bar: Selector de Vista + Periodo + Frecuencia */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-4 shadow-2xs">
        {viewSelector}

        {/* Controles de Periodo y Frecuencia */}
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
              {Array.from({ length: Math.max(todayYear + 1, selectedYear) - 2019 }, (_, index) => 2020 + index).map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>

          <select
            value={frequencyFilter}
            onChange={(e) => setFrequencyFilter(e.target.value as any)}
            className="bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-bold text-slate-700 cursor-pointer"
          >
            <option value="todos">Frecuencia</option>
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
                  ? `Emitir los ${summaryStats.dueNowServices} servicio(s) exigibles hasta hoy`
                  : "No hay servicios pendientes por emitir hoy; los demás están programados para su fecha de ciclo"
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#004ac6] hover:bg-[#003da6] disabled:opacity-40 text-white rounded-lg text-xs font-bold shadow-xs transition cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {emittingBatch
                  ? `Emitiendo ${batchProgress}`
                  : summaryStats.dueNowServices > 0
                  ? `Facturar Lote (${summaryStats.dueNowServices})`
                  : "Al día (0 hoy)"}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip limpio y directo */}
      {savedRuns.length > 0 && <div className="rounded-lg border bg-white p-3 space-y-2" aria-label="Lotes pendientes">
        <p className="text-sm font-semibold">Lotes guardados pendientes de completar</p>
        {savedRuns.map(run => <button key={run.id} disabled={emittingBatch} onClick={() => { void resumeBillingRun(run); }} className="block text-sm text-blue-700 underline disabled:opacity-50">Reanudar lote {run.id.slice(0, 8)} · {run.units.filter(unit => unit.status === "completed").length}/{run.units.length} confirmados</button>)}
      </div>}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-white p-3.5 rounded-xl border border-slate-200">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
            Clientes
          </span>
          <span className="text-lg font-black text-slate-900 font-mono">
            {summaryStats.totalClients}
          </span>
        </div>

        <div className={`bg-white p-3.5 rounded-xl border ${summaryStats.dueNowServices > 0 ? "border-amber-200 bg-amber-50/30" : "border-emerald-200 bg-emerald-50/30"}`}>
          <span className={`text-[10px] font-bold uppercase tracking-wider block ${summaryStats.dueNowServices > 0 ? "text-amber-700" : "text-emerald-700"}`}>
            Pendientes hoy
          </span>
          <span className={`text-lg font-black font-mono ${summaryStats.dueNowServices > 0 ? "text-amber-700" : "text-emerald-700"}`}>
            {summaryStats.dueNowServices}
          </span>
          {summaryStats.scheduledFutureServices > 0 && (
            <span className="text-[10px] text-slate-500 block mt-0.5">
              Programados: {summaryStats.scheduledFutureServices}
            </span>
          )}
        </div>

        <div className="bg-white p-3.5 rounded-xl border border-slate-200 bg-slate-50/40">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
            Enviados / Excluidos
          </span>
          <span className="text-lg font-black text-slate-700 font-mono">
            {summaryStats.totalNonBillableServices}
          </span>
        </div>

        <div className="bg-white p-3.5 rounded-xl border border-blue-200 bg-blue-50/30">
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#004ac6] block">
            Exigible hoy
          </span>
          <span className="text-lg font-black text-[#004ac6] font-mono">
            ${summaryStats.dueNowAmount.toFixed(2)}
          </span>
          {summaryStats.scheduledFutureAmount > 0 && (
            <span className="text-[10px] text-slate-500 block mt-0.5 font-mono">
              Programado: ${summaryStats.scheduledFutureAmount.toFixed(2)}
            </span>
          )}
        </div>
      </div>

      {/* Buscador + Filtros secundarios */}
      <div className="bg-white rounded-xl border border-slate-200 p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            placeholder="Buscar cliente, RUC o servicio..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full text-xs pl-9 pr-3 py-2 rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:outline-hidden focus:ring-1 focus:ring-[#004ac6]"
          />
        </div>

        {subView === "renovaciones" && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "todos", label: "Todos" },
                { id: "por_renovar", label: "Por Renovar" },
                { id: "no_facturados", label: "No Facturados" },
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
      {/* SUB-VISTA 1: LOTE DE FACTURACIÓN RECURRENTE POR CLIENTE                   */}
      {/* ========================================================================= */}
      {subView === "lote" && (
        <div className="bg-white rounded-xl border border-[#e2e8f0] overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="table-fixed w-full text-left text-xs border-collapse">
              <thead className="bg-[#f8f9ff] text-[#004ac6] font-bold text-xs uppercase tracking-wider border-b border-[#e2e8f0]">
                <tr>
                  <th className="py-3 px-4 w-3/12">Cliente</th>
                  <th className="py-3 px-3 w-1/12">Ciclo</th>
                  <th className="py-3 px-3 text-center w-1/12">Por emitir</th>
                  <th className="py-3 px-3 text-center w-1/12">No incluidos</th>
                  <th className="py-3 px-3 text-right w-1/12">Subtotal</th>
                  <th className="py-3 px-3 text-right w-1/12">IVA</th>
                  <th className="py-3 px-4 text-right font-black w-1/12">Total</th>
                  <th className="py-3 px-3 text-center w-1/12">Estado</th>
                  <th className="py-3 px-4 text-right w-2/12">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recurringClientsRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-slate-400">
                      No se encontraron clientes recurrentes con los filtros seleccionados.
                    </td>
                  </tr>
                ) : (
                  recurringClientsRows.map((row) => {
                    const isExpanded = expandedClientId === row.client.id;
                    return (
                      <React.Fragment key={row.client.id}>
                        <tr className="hover:bg-slate-50/70 transition">
                          <td className="py-3.5 px-4">
                            <div className="ui-emphasis font-bold text-slate-900">{row.client.businessName}</div>
                            <div className="text-[10px] font-mono text-slate-500">
                              RUC/CI: {row.client.identificationNumber}
                            </div>
                          </td>

                          <td className="py-3.5 px-3">
                            <div className="space-y-1">
                              <Badge className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-[#004ac6] border border-blue-200">
                                {row.freqLabel}
                              </Badge>
                              <div className="flex items-center gap-1">
                                <Badge
                                  className={`px-1.5 py-0.2 rounded text-[9px] font-black uppercase border ${
                                    row.hasPrepago
                                      ? "bg-cyan-50 text-cyan-800 border-cyan-200"
                                      : "bg-purple-50 text-purple-800 border-purple-200"
                                  }`}
                                >
                                  {row.modalityLabel}
                                </Badge>
                                <span className="text-[10px] text-slate-500 font-mono" title={`Cobro: Día ${row.billingDay} • Aviso previo: Día ${row.advanceNoticeDay}`}>
                                  D{row.billingDay}
                                </span>
                              </div>
                            </div>
                          </td>

                          <td className="py-3.5 px-3 text-center">
                            <Badge className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              {row.billableServices.length} de {row.services.length}
                            </Badge>
                          </td>

                          <td className="py-3.5 px-3 text-center">
                            {row.nonBillableServices.length > 0 ? (
                              <Badge className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                {row.nonBillableServices.length} excluido(s)
                              </Badge>
                            ) : (
                              <span className="text-slate-400 text-[11px]">0</span>
                            )}
                          </td>

                          <td className="py-3.5 px-3 text-right font-mono text-slate-700">
                            ${row.subtotal.toFixed(2)}
                          </td>

                          <td className="py-3.5 px-3 text-right font-mono text-sky-600 font-semibold">
                            ${row.iva.toFixed(2)}
                          </td>

                          <td className="ui-emphasis py-3.5 px-4 text-right font-mono font-black text-slate-900 text-sm">
                            ${row.total.toFixed(2)}
                          </td>

                          <td className="py-3.5 px-3 text-center">
                            {row.alreadyBilledInPeriod ? (
                              <div className="inline-flex flex-col items-center gap-0.5">
                                <Badge status="enviado" className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  Enviado
                                </Badge>
                                {row.nextRenewalDate && row.daysUntilNextRenewal !== undefined && row.daysUntilNextRenewal > 0 && (
                                  <span className="text-[10px] text-slate-500 whitespace-nowrap">
                                    Próx. {formatShortMonthYearEs(row.nextRenewalDate)} ({row.daysUntilNextRenewal}d)
                                  </span>
                                )}
                              </div>
                            ) : row.billableServices.length === 0 ? (
                              <Badge className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-100 text-slate-500 border border-slate-200">
                                Revisar período
                              </Badge>
                            ) : row.dueNowCount === 0 && row.scheduledFutureCount > 0 ? (
                              <div className="inline-flex flex-col items-center gap-0.5">
                                <Badge
                                  status={row.hasPriorEmission || row.anyIssuedInPeriod ? "al dia" : "programado"}
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase border whitespace-nowrap ${
                                    row.hasPriorEmission || row.anyIssuedInPeriod
                                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                      : "bg-sky-50 text-sky-700 border-sky-200"
                                  }`}
                                >
                                  {row.hasPriorEmission || row.anyIssuedInPeriod
                                    ? `Al día · ${formatShortMonthYearEs(row.nextIssueDate)}`
                                    : `Programado · ${formatShortMonthYearEs(row.nextIssueDate)}`}
                                </Badge>
                                {row.nextIssueDate && row.daysUntilNextIssue !== undefined && (
                                  <span className="text-[10px] text-slate-500 whitespace-nowrap">
                                    Faltan {row.daysUntilNextIssue}d ({formatDateEC(row.nextIssueDate)})
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div className="inline-flex flex-col items-center gap-0.5">
                                <Badge status="pendiente" className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap">
                                  Pendiente hoy
                                </Badge>
                                {row.scheduledFutureCount > 0 && (
                                  <span className="text-[10px] text-slate-500 whitespace-nowrap">
                                    +{row.scheduledFutureCount} programado(s)
                                  </span>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedClientId(isExpanded ? null : row.client.id)
                                }
                                className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                title="Ver o apagar servicios individuales de este cliente antes de facturar"
                              >
                                <SlidersHorizontal className="w-3 h-3 text-[#004ac6]" />
                                <span>Servicios ({row.services.length})</span>
                                {isExpanded ? (
                                  <ChevronUp className="w-3 h-3" />
                                ) : (
                                  <ChevronDown className="w-3 h-3" />
                                )}
                              </button>

                              <button
                                type="button"
                                disabled={
                                  row.billableServices.length === 0 ||
                                  emittingBatch || emittingClientId === row.client.id
                                }
                                onClick={() =>
                                  handleEmitClientInvoice(row.client.id, row.client.businessName)
                                }
                                title={
                                  row.dueNowCount === 0 && row.scheduledFutureCount > 0 && row.nextIssueDate
                                    ? `Programado para emitirse el ${formatDateEC(row.nextIssueDate)} (faltan ${row.daysUntilNextIssue}d). Úsalo solo si deseas emitir anticipadamente.`
                                    : undefined
                                }
                                className={`px-3 py-1 rounded-lg disabled:opacity-40 font-bold text-[11px] transition cursor-pointer ${
                                  row.dueNowCount === 0 && row.scheduledFutureCount > 0 && !row.alreadyBilledInPeriod
                                    ? "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                    : "bg-[#004ac6] hover:bg-[#003da6] text-white"
                                }`}
                              >
                                {emittingClientId === row.client.id
                                  ? "Emitiendo..."
                                  : row.alreadyBilledInPeriod
                                  ? "Ya emitida"
                                  : row.dueNowCount === 0 && row.scheduledFutureCount > 0
                                  ? "Emitir anticipado"
                                  : row.canReissue ? "Volver a emitir" : "Generar Nota Venta"}
                              </button>

                              {row.services.length > 0 && (
                                <ActionIconButton action="delete" type="button" onClick={() =>
                                    handlePurgeAllClientServices(
                                      row.client.id,
                                      row.client.businessName,
                                      row.services.length
                                    )
                                  } title={`Eliminar los ${row.services.length} servicios de ${row.client.businessName}`} />
                              )}
                            </div>
                          </td>
                        </tr>

                        {/* Desplegable limpio para encender/apagar y eliminar servicios del cliente */}
                        {isExpanded && (
                          <tr className="bg-slate-50/90">
                            <td colSpan={9} className="p-4 px-6 border-b border-slate-200">
                              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
                                <div className="flex items-center justify-between px-4 py-2.5 bg-slate-50 border-b border-slate-200">
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold text-slate-800 text-xs">
                                      Servicios Recurrentes ({row.services.length})
                                    </span>
                                    <span className="ui-emphasis text-[10px] text-slate-500">
                                      — {row.client.businessName}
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
                                      <th className="py-2 px-4">Servicio</th>
                                      <th className="py-2 px-3">Ciclo</th>
                                      <th className="py-2 px-3">Modalidad</th>
                                      <th className="py-2 px-3">Renovación</th>
                                      <th className="py-2 px-3 text-center">Estado</th>
                                      <th className="py-2 px-3 text-center">Facturar</th>
                                      <th className="py-2 px-4 text-right">Tarifa</th>
                                      <th className="py-2 px-3 text-center">Acciones</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {row.services.map((svc) => {
                                      const billable = isServiceBillable(svc, periodKey);
                                      const price = svc.customPrice ?? svc.basePrice ?? 0;
                                      const svcPlan = row.servicePlanById.get(svc.id);
                                      const todayDate = getEcuadorDate();
                                      const svcIssueDate = svcPlan?.plan.eligible ? svcPlan.plan.issueDate : undefined;
                                      const svcDaysLeft = svcIssueDate ? diffInCalendarDays(todayDate, svcIssueDate) : undefined;
                                      return (
                                        <tr key={svc.id} className="hover:bg-slate-50/60 transition">
                                          <td className="ui-emphasis py-2.5 px-4 font-bold text-slate-800">
                                            {svc.planName}
                                            {svcPlan?.issued ? (
                                              <p className="mt-1 max-w-xs whitespace-normal text-[11px] font-medium text-emerald-700">
                                                Enviado en este período{svc.nextRenewalDate ? ` · Próx. ${formatShortMonthYearEs(svc.nextRenewalDate)}` : ""}.
                                              </p>
                                            ) : svcIssueDate && svcIssueDate > todayDate ? (
                                              <p className="mt-1 max-w-xs whitespace-normal text-[11px] font-medium text-sky-700">
                                                Programado: emite el {formatDateEC(svcIssueDate)} (faltan {svcDaysLeft}d){svc.lastBilledPeriod ? ` · Últ. enviado: ${formatShortMonthYearEs(svc.lastBilledPeriod)}` : ""}.
                                              </p>
                                            ) : svcIssueDate && svcIssueDate <= todayDate ? (
                                              <p className="mt-1 max-w-xs whitespace-normal text-[11px] font-medium text-amber-800">
                                                Exigible desde {formatDateEC(svcIssueDate)}.
                                              </p>
                                            ) : (
                                              row.exclusionReasons.filter(reason => reason.id === svc.id).map(reason => <p key={reason.id} className="mt-1 max-w-xs whitespace-normal text-[11px] font-normal text-amber-800">{reason.reason}</p>)
                                            )}
                                          </td>
                                          <td className="py-2.5 px-3 capitalize text-slate-600">
                                            {svc.billingFrequency || "mensual"}
                                          </td>
                                          <td className="py-2.5 px-3">
                                            <Badge
                                              className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase border ${
                                                svc.billingType === "prepago"
                                                  ? "bg-cyan-50 text-cyan-800 border-cyan-200"
                                                  : "bg-purple-50 text-purple-800 border-purple-200"
                                              }`}
                                            >
                                              {svc.billingType === "prepago" ? "PREPAGO" : "POSTPAGO"}
                                            </Badge>
                                            <span className="text-[10px] text-slate-400 block font-mono">
                                              Día {svc.billingDay ?? 1}
                                            </span>
                                          </td>
                                          <td className="py-2.5 px-3 font-mono text-slate-600">
                                            {svc.nextRenewalDate || "—"}
                                          </td>
                                          <td className="py-2.5 px-3 text-center">
                                            <select
                                              value={svc.status}
                                              onChange={(e) => {
                                                const st = e.target.value as ServiceStatus;
                                                updateClientService(svc.id, {
                                                  status: st,
                                                });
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
                                                  : "bg-amber-50 text-amber-800 border-amber-200"
                                              }`}
                                            >
                                              {billable ? "Sí" : "No"}
                                            </button>
                                          </td>
                                          <td className="py-2.5 px-4 text-right font-mono font-bold">
                                            ${price.toFixed(2)}
                                          </td>
                                          <td className="py-2.5 px-3 text-center">
                                            <ActionIconButton action="delete" type="button" onClick={() =>
                                                handleDeleteService(
                                                  svc.id,
                                                  svc.planName,
                                                  row.client.businessName
                                                )
                                              } title="Eliminar este servicio recurrente" />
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
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-VISTA 2: SEGUIMIENTO GLOBAL DE SERVICIOS & ALERTAS DE RENOVACIÓN      */}
      {/* ========================================================================= */}
      {subView === "renovaciones" && (
        <div className="bg-white rounded-xl border border-[#e2e8f0] overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="table-fixed w-full text-left text-xs border-collapse">
              <thead className="bg-[#f8f9ff] text-[#004ac6] font-bold text-xs uppercase tracking-wider border-b border-[#e2e8f0]">
                <tr>
                  <th className="py-3 px-4 w-3/12">Cliente</th>
                  <th className="py-3 px-4 w-3/12">Servicio</th>
                  <th className="py-3 px-3 w-1/12">Ciclo</th>
                  <th className="py-3 px-3 w-1/12">Renovación</th>
                  <th className="py-3 px-3 text-center w-1/12">Estado</th>
                  <th className="py-3 px-3 text-center w-1/12">Facturar</th>
                  <th className="py-3 px-3 text-right w-1/12">Tarifa</th>
                  <th className="py-3 px-4 text-right w-1/12">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {enrichedServices.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-slate-400">
                      No hay servicios que coincidan con el filtro seleccionado.
                    </td>
                  </tr>
                ) : (
                  enrichedServices.map(({ svc, client, renewal, isBillable }) => {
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
                          <div className="ui-emphasis font-bold text-slate-900">{client.businessName}</div>
                          <div className="text-[10px] text-slate-500 font-mono">
                            {client.phone} • {client.email}
                          </div>
                        </td>

                        <td className="py-3 px-4">
                          <div className="ui-emphasis font-bold text-slate-800">{svc.planName}</div>
                          {svc.lastBilledPeriod && (
                            <span className="ui-cell-meta block text-emerald-700">
                              Últ. enviado: {formatShortMonthYearEs(svc.lastBilledPeriod)}
                            </span>
                          )}
                          {(svc.lastNotificationPreparedAt || svc.lastNotificationSentAt) && (
                            <span className="ui-cell-meta block">
                              Aviso preparado: {svc.lastNotificationPreparedAt || svc.lastNotificationSentAt}
                            </span>
                          )}
                        </td>

                        <td className="py-3 px-3">
                          <select
                            value={svc.billingFrequency || "mensual"}
                            onChange={(e) =>
                              updateClientService(svc.id, {
                                billingFrequency: e.target.value as ServiceBillingFrequency,
                              })
                            }
                            className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-700 cursor-pointer"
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
                              onChange={(e) =>
                                updateClientService(svc.id, { nextRenewalDate: e.target.value })
                              }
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
                              updateClientService(svc.id, {
                                status: st,
                              });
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

                        <td className="py-3 px-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleToggleBillable(svc)}
                            disabled={svc.status !== "activo"}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase border cursor-pointer ${
                              isBillable
                                ? "bg-blue-50 text-[#004ac6] border-blue-200"
                                : "bg-amber-50 text-amber-800 border-amber-200"
                            }`}
                          >
                            {isBillable ? (
                              <>
                                <CheckCircle2 className="w-3 h-3" />
                                <span>Facturable</span>
                              </>
                            ) : (
                              <>
                                <Ban className="w-3 h-3" />
                                <span>No Facturado</span>
                              </>
                            )}
                          </button>
                        </td>

                        <td className="py-3 px-3 text-right font-mono font-bold text-slate-800">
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
                              <MessageCircle className="w-4 h-4" />
                            </button>

                            <button
                              type="button"
                              onClick={() => handleNotifyEmail(client, svc)}
                              className="p-1.5 text-[#004ac6] hover:bg-blue-50 rounded-lg transition cursor-pointer"
                              title="Avisar por Correo Electrónico"
                            >
                              <Mail className="w-4 h-4" />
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
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                              title="Confirmar renovación y avanzar fecha al próximo ciclo"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>Renovar</span>
                            </button>

                            <ActionIconButton action="delete" type="button" onClick={() =>
                                handleDeleteService(svc.id, svc.planName, client.businessName)
                              } title="Eliminar este servicio recurrente" />
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
