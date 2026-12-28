"use client";

import { createSearchMatcher } from "@/lib/search";

import { useMemo, useState } from "react";
import { Eye } from "lucide-react";
import { ActionIconButton } from "@/components/ui/ActionIconButton";
import { DocumentTablePagination, useDocumentPagination } from "@/components/ui/DocumentTablePagination";
import { inReportPeriod } from "@/lib/company-reporting";
import { cents, maxPaymentDateAllowed, money, validDate } from "@/lib/commercial-core";
import { receivedPayments, type ReceivedPayment } from "@/lib/payment-report";
import { getEcuadorDate } from "@/lib/date-utils";
import { canUser } from "@/lib/permissions";
import { canReadCollection } from "@/lib/persistence-contracts";
import { downloadReport, type ReportColumn } from "@/lib/report-export";
import { useApp } from "@/lib/state";
import { useToast } from "@/lib/toast-context";
import { ReceivedPaymentDialog, type ReceivedPaymentDialogMode } from "./ReceivedPaymentDialog";

const columns: ReportColumn[] = [
  { key: "date", label: "Fecha del pago", date: true },
  { key: "account", label: "Cuenta de recepción" },
  { key: "reference", label: "N.º de comprobante del pago" },
  { key: "amount", label: "Importe en USD", money: true },
  { key: "method", label: "Forma de pago" },
  { key: "kind", label: "Tipo" },
  { key: "client", label: "Cliente" },
  { key: "ruc", label: "RUC o cédula" },
  { key: "originDocument", label: "Comprobante de venta de origen" },
  { key: "documents", label: "Comprobantes aplicados" },
  { key: "status", label: "Estado de referencia" },
  { key: "movementId", label: "ID del movimiento" },
];
const field = "block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs";
const action = "rounded-lg border border-slate-300 px-3 py-2 font-semibold hover:bg-slate-50 disabled:opacity-50";

export function ReceivedPaymentsReport({ from, to }: { from: string; to: string }) {
  const { currentUser, financialMovements, monthlyCharges, clientAdvances, bankAccounts } = useApp();
  const { showError } = useToast();
  const [search, setSearch] = useState("");
  const [accountId, setAccountId] = useState("");
  const [status, setStatus] = useState("");
  const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState<{ row: ReceivedPayment; mode: ReceivedPaymentDialogMode } | null>(null);
  const receipts = useMemo(() => receivedPayments({ financialMovements, monthlyCharges, clientAdvances, bankAccounts }),
    [financialMovements, monthlyCharges, clientAdvances, bankAccounts]);
  const accounts = [...new Map(receipts.filter(row => row.accountId).map(row => [row.accountId, row.account || row.accountId])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1], "es"));
  const matches = createSearchMatcher(search);
  const results = receipts.filter(row => inReportPeriod(row.date, from, to)
    && (!accountId || row.accountId === accountId) && (!status || row.status === status)
    && matches(row.reference, row.originDocument, row.documents, row.client, row.ruc));
  const page = useDocumentPagination(results, [from, to, accountId, status, search]);
  const today = getEcuadorDate();
  const maxAllowedDate = maxPaymentDateAllowed(today);
  const posted = results.filter(row => row.movementId && validDate(row.date) && row.date <= maxAllowedDate);
  const total = money(posted.reduce((sum, row) => sum + cents(row.amount), 0));
  const nextBusinessDayPayments = posted.filter(row => row.date > today);
  const withholdings = results.filter(row => row.kind === "Retención SRI");
  const withholdingsTotal = money(withholdings.reduce((sum, row) => sum + cents(row.amount), 0));
  const missingReferences = posted.filter(row => row.status === "Sin comprobante");
  const missingTotal = money(missingReferences.reduce((sum, row) => sum + cents(row.amount), 0));
  const dateIssues = results.filter(row => row.movementId && (!validDate(row.date) || row.date > maxAllowedDate)).length;
  const canExport = canUser(currentUser, "finanzas", "canExportReports");
  const canEdit = canUser(currentUser, "finanzas", "canRegisterReceipts");
  const canVoid = canUser(currentUser, "finanzas", "canCancelPayments");
  const duplicateCount = selected?.row.reference ? receipts.filter(row => row.movementId && row.date === selected.row.date && row.accountId === selected.row.accountId && row.reference === selected.row.reference).length : 0;

  async function exportPayments(format: "xlsx" | "csv") {
    setExporting(true);
    try {
      await downloadReport(results, columns, "Pagos_recibidos", format,
        `Desde ${from || "inicio"} hasta ${to || "sin límite"} | Cuenta ${accounts.find(([id]) => id === accountId)?.[1] || "todas"} | Estado ${status || "todos"} | Búsqueda ${search || "todas"}`);
    } catch {
      showError("No se pudo exportar", "Inténtalo nuevamente.");
    } finally {
      setExporting(false);
    }
  }

  if (!canReadCollection(currentUser, "financialMovements")) return <p role="status">Tu perfil no tiene acceso a los movimientos financieros.</p>;

  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white text-xs">
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="text-base font-semibold">Pagos recibidos</h2>
        {canExport && <div className="flex flex-wrap gap-2"><button type="button" disabled={exporting || !results.length} className={action} onClick={() => void exportPayments("xlsx")}>Exportar Excel</button><button type="button" disabled={exporting || !results.length} className={action} onClick={() => void exportPayments("csv")}>Exportar CSV</button></div>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="grid gap-1 font-medium">Buscar pago<input className={field} type="search" value={search} placeholder="Comprobante, cliente o RUC" onChange={event => setSearch(event.target.value)} /></label>
        <label className="grid gap-1 font-medium">Cuenta de recepción<select className={field} value={accountId} onChange={event => setAccountId(event.target.value)}><option value="">Todas las cuentas y cajas</option>{accounts.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label className="grid gap-1 font-medium">Estado de referencia<select className={field} value={status} onChange={event => setStatus(event.target.value)}><option value="">Todos los estados</option>{["Con comprobante", "Retención SRI", "Sin comprobante", "Revisar referencia de venta", "Sin movimiento vinculado"].map(label => <option key={label}>{label}</option>)}</select></label>
      </div>
      <p className="text-slate-600 tabular-nums">
        {results.length} resultados · Total de ingresos con movimiento <strong className="ui-emphasis">${total.toFixed(2)}</strong>
        {withholdings.length > 0 && <> · Retenciones SRI (crédito tributario, sin banco): <strong className="text-indigo-700">${withholdingsTotal.toFixed(2)}</strong> ({withholdings.length})</>}
      </p>
      {missingReferences.length > 0 && <p className="text-amber-800 tabular-nums">Sin comprobante bancario: {missingReferences.length} pagos por ${missingTotal.toFixed(2)}</p>}
      {nextBusinessDayPayments.length > 0 && <p role="status" className="text-blue-800">{nextBusinessDayPayments.length} pago(s) con fecha efectiva bancaria próxima (hasta {maxAllowedDate}), incluidos en cartera, bancos y caja.</p>}
      {dateIssues > 0 && <p role="status" className="text-amber-800">{dateIssues} pagos con fecha fuera de rango pendiente de corrección, fuera del total de caja.</p>}
    </div>
    <div role="region" aria-label="Listado de pagos recibidos" tabIndex={0} className="overflow-x-auto">
      <table className="w-full min-w-[60rem] text-left">
        <thead className="bg-[#f8f9ff] text-[#004ac6]"><tr>{["Fecha", "Cuenta / Forma de pago", "Comprobante del pago", "Cliente / RUC", "Comprobantes de venta", "Importe", "Estado de referencia", "Acciones"].map(label => <th key={label} scope="col" className={`px-4 py-3 ${label === "Acciones" ? "text-right" : ""}`}>{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">
          {page.rows.map(row => <tr key={row.id} className="hover:bg-slate-50">
            <td className="whitespace-nowrap px-4 py-3">{row.date || "—"}</td>
            <td className="px-4 py-3">
              {row.account || "—"}
              <small className="block text-slate-500">{row.method}</small>
              {row.kind === "Retención SRI" && (row.withholdingIrAmount || row.withholdingIvaAmount) && (
                <small className="block text-indigo-700">
                  {row.withholdingIrAmount ? `IR $${row.withholdingIrAmount.toFixed(2)}` : ""}{row.withholdingIrAmount && row.withholdingIvaAmount ? " · " : ""}{row.withholdingIvaAmount ? `IVA $${row.withholdingIvaAmount.toFixed(2)}` : ""}
                </small>
              )}
            </td>
            <td className="px-4 py-3 font-mono [overflow-wrap:anywhere]">{row.reference || "—"}</td>
            <td className="px-4 py-3"><span className="ui-emphasis">{row.client || "—"}</span><small className="block text-slate-500">{row.ruc}</small></td>
            <td className="px-4 py-3">{row.documents || row.kind}{row.originDocument && row.originDocument !== row.documents && <small className="block text-slate-500">Origen {row.originDocument}</small>}</td>
            <td className="ui-emphasis whitespace-nowrap px-4 py-3 text-right font-mono">${row.amount.toFixed(2)}</td>
            <td className="px-4 py-3">{row.status}</td>
            <td className="px-4 py-3">
              <div className="flex justify-end gap-1.5">
                <button type="button" aria-label="Ver detalle del pago" title="Ver detalle del pago" onClick={() => setSelected({ row, mode: "view" })}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600">
                  <Eye aria-hidden="true" className="size-4" />
                </button>
                {canEdit && <ActionIconButton action="edit" label="Editar cobro" title={row.correction ? "Editar cobro" : "El vínculo del cobro requiere revisión"}
                  disabled={!row.correction} onClick={() => setSelected({ row, mode: "edit" })} />}
                {canVoid && <ActionIconButton action="delete" label="Anular cobro" title={row.correction?.canVoid ? "Anular cobro" : "Revisa el vínculo o las aplicaciones en el detalle"}
                  disabled={!row.correction?.canVoid} onClick={() => setSelected({ row, mode: "void" })} />}
              </div>
            </td>
          </tr>)}
          {!results.length && <tr><td colSpan={8} className="p-8 text-center text-slate-500">No hay pagos con estos filtros.</td></tr>}
        </tbody>
      </table>
    </div>
    <DocumentTablePagination {...page.controls} />
    {selected && <ReceivedPaymentDialog key={`${selected.row.id}-${selected.mode}`} row={selected.row} mode={selected.mode} duplicateCount={duplicateCount} onClose={() => setSelected(null)} />}
  </section>;
}
