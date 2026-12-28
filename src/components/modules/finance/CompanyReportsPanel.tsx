"use client";

import { createSearchMatcher } from "@/lib/search";

import { DocumentTablePagination, useDocumentPagination } from "@/components/ui/DocumentTablePagination";

import { useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ExternalLink, Eye, X } from "lucide-react";
import { useApp } from "@/lib/state";
import { companyPeriodReport, reportNet, purchaseBalance } from "@/lib/company-reporting";
import { expenseCategoriesWithDefaults } from "@/lib/expense-categories";
import { formatFinanceCategory } from "./FinanceDashboard";
import { getEcuadorDate, addMonthsSafely } from "@/lib/date-utils";
import { addDays } from "@/lib/commercial-core";
import { canUser } from "@/lib/permissions";
import { canReadBillingDocument, canReadCollection } from "@/lib/persistence-contracts";
import { downloadReport, type ReportColumn } from "@/lib/report-export";
import { printHtmlElement } from "@/lib/print-service";
import { useToast } from "@/lib/toast-context";
import { ClientCommercialReport } from "../clients/ClientCommercialReport";
import { ReceivedPaymentsReport } from "./ReceivedPaymentsReport";
import { Badge } from "@/components/ui/Badge";
import clsx from "clsx";
import { twMerge } from "tailwind-merge";

type Tab = "resumen" | "clientes" | "ventas" | "compras" | "gastos" | "caja" | "detalle" | "pagos";
const button = "rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-50";
const field = "min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs";
const cn = (...classes: Parameters<typeof clsx>) => twMerge(clsx(...classes));
const validTabs: ReadonlySet<Tab> = new Set(["resumen", "clientes", "ventas", "compras", "gastos", "caja", "detalle", "pagos"]);
const tabTitles: Record<Tab, string> = {
  resumen: "Reportes de la empresa",
  clientes: "Clientes y servicios",
  ventas: "Reporte de ventas",
  compras: "Reporte de compras",
  gastos: "Reporte de gastos",
  pagos: "Pagos recibidos",
  caja: "Caja y bancos",
  detalle: "Detalle financiero",
};
export function CompanyReportsPanel({ from, to, onPeriodChange, children }: { from: string; to: string; onPeriodChange: (from: string, to: string) => void; children: ReactNode }) {
  const source = useApp(), { showError } = useToast();
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get("reporte") as Tab | null;
  const isStandalone = searchParams.get("vista") === "solo";
  const [tab, setTab] = useState<Tab>(() => (requestedTab && validTabs.has(requestedTab) ? requestedTab : "resumen"));
  const [search, setSearch] = useState(""), [status, setStatus] = useState(""), [bankFilter, setBankFilter] = useState("");
  const [selectedBankId, setSelectedBankId] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null), report = companyPeriodReport(source, from, to);
  const canExport = canUser(source.currentUser, "finanzas", "canExportReports"), canCosts = canUser(source.currentUser, "inventarios", "canViewCosts");
  const partial = report.missingCosts > 0 || report.unknownPurchases > 0 || report.duplicateExpenses > 0 || report.needsExpenseReview;
  const canViewBalances = canUser(source.currentUser, "finanzas", "canViewBankBalances");
  const limited = !canViewBalances || !canReadBillingDocument(source.currentUser, { documentType: "nota_venta" })
    || !canReadBillingDocument(source.currentUser, { documentType: "factura" })
    || !["purchaseInvoices", "billingCreditNotes", "billingDebitNotes"].every(key => canReadCollection(source.currentUser, key as "purchaseInvoices" | "billingCreditNotes" | "billingDebitNotes"));
  const criteria = `Desde ${from || "el inicio"} hasta ${to || "sin límite"}; búsqueda: ${search || "todas"}; estado: ${status || "todos"}. Saldos globales actuales al ${getEcuadorDate()}.${limited ? " Vista limitada por permisos; no representa el estado completo de la empresa." : ""}${partial ? " Resultado operativo parcial: revisar costos y clasificaciones pendientes." : ""}`;
  let columns: ReportColumn[] = [{ key: "concept", label: "Concepto" }, { key: "amount", label: "Valor", money: true }];
  let rows: Record<string, unknown>[] = [
    { concept: "Ventas netas sin IVA y ajustes autorizados", amount: report.netSales },
    { concept: "Costo de inventario vendido", amount: canCosts ? report.cost : "Sin permiso de costos" },
    { concept: "Costos de catálogo de servicios / productos sin stock (referencia; no se restan de nuevo)", amount: canCosts ? report.referenceCost : "Sin permiso de costos" },
    { concept: "Compras sin inventario / servicios (sin IVA)", amount: report.directPurchaseCost },
    { concept: "Gastos registrados", amount: report.opex },
    { concept: `Resultado operativo estimado${partial ? " (parcial)" : ""}`, amount: canCosts ? report.operatingResult : "Sin permiso de costos" },
    { concept: "Entradas reales de dinero", amount: report.incoming }, { concept: "Salidas reales de dinero", amount: report.outgoing },
    { concept: "Flujo neto de caja del período", amount: report.cashFlow }, { concept: "Anticipos recibidos en el período (incluidos en entradas)", amount: report.advancesReceived },
    { concept: "Compras totales del período (incluyen inventario e IVA)", amount: report.purchaseTotal },
    { concept: "Deuda actual de clientes", amount: report.receivables }, { concept: "Deuda actual con proveedores", amount: report.payables },
    { concept: "Saldo a favor actual de clientes", amount: report.availableCredit }, { concept: "Bancos y cajas actuales", amount: canViewBalances ? report.liquidity : "Sin permiso de saldos" },
    { concept: "Partidas vendidas sin costo registrado", amount: `${report.missingCosts} partidas` },
  ];
  if (tab === "ventas") {
    columns = [{ key: "date", label: "Fecha", date: true }, { key: "documentNumber", label: "Comprobante" }, { key: "clientName", label: "Cliente" }, { key: "net", label: "Venta sin IVA", money: true }, { key: "total", label: "Total con IVA", money: true }, { key: "status", label: "Estado" }];
    rows = report.sales.map(sale => ({ ...sale, net: reportNet(sale) / 100 }));
  } else if (tab === "compras") {
    columns = [{ key: "date", label: "Fecha", date: true }, { key: "documentNumber", label: "Comprobante" }, { key: "supplierName", label: "Proveedor" }, { key: "net", label: "Compra sin IVA", money: true }, { key: "total", label: "Total con IVA", money: true }, { key: "paidAmount", label: "Pagado actual", money: true }, { key: "balanceRemaining", label: "Saldo actual", money: true }, { key: "paymentStatus", label: "Estado" }];
    rows = report.purchases.map(purchase => ({ ...purchase, net: reportNet(purchase) / 100, paidAmount: purchase.paidAmount || 0, balanceRemaining: purchaseBalance(purchase) }));
  } else if (tab === "gastos") {
    columns = [{ key: "expenseDate", label: "Fecha", date: true }, { key: "supplierName", label: "Proveedor / beneficiario" }, { key: "category", label: "Categoría" }, { key: "description", label: "Concepto" }, { key: "invoiceNumber", label: "Referencia" }, { key: "amount", label: "Gasto registrado", money: true }];
    rows = report.expenses;
  } else if (tab === "caja") {
    columns = [{ key: "date", label: "Fecha", date: true }, { key: "type", label: "Movimiento" }, { key: "category", label: "Categoría" }, { key: "description", label: "Concepto" }, { key: "bankAccountName", label: "Cuenta" }, { key: "amount", label: "Importe", money: true }];
    const names = new Map(expenseCategoriesWithDefaults(source.expenseCategories).map(category => [category.id, category.name]));
    rows = report.movements.map(row => ({ ...row,
      type: row.type === "ingreso" ? "Ingreso" : "Egreso",
      category: names.get(row.category) || formatFinanceCategory(row.category),
    }));
  }
  const states = [...new Set(rows.map(row => String(row.status || row.paymentStatus || row.type || "")))].filter(Boolean);
  const bankNamesInTab = tab === "caja" ? [...new Set(rows.map(row => String(row.bankAccountName || "")).filter(Boolean))].sort() : [];
  const matches = createSearchMatcher(search);
  const filteredRows = rows.filter(row =>
    (!status || String(row.status || row.paymentStatus || row.type) === status) &&
    (tab !== "caja" || !bankFilter || String(row.bankAccountName || "") === bankFilter) &&
    matches(row.clientRuc, row.supplierRuc, ...columns.map(column => row[column.key]))
  );
  const paginatedTab = tab === "ventas" || tab === "compras" || tab === "gastos" || tab === "caja";
  const sortColumn = tab === "ventas" || tab === "compras" ? "documentNumber" : tab === "gastos" ? "expenseDate" : tab === "caja" ? "date" : undefined;
  const documentsPage = useDocumentPagination(filteredRows, [tab, from, to, search, status, bankFilter]);
  const selectedBank = tab === "caja" && selectedBankId ? report.banks.find(bank => bank.id === selectedBankId) || null : null;
  const selectedBankMovements = selectedBank
    ? report.movements.filter(m => m.bankAccountId === selectedBank.id || m.bankAccountName === selectedBank.bankName)
    : [];
  const cashIncoming = tab === "caja" ? filteredRows.filter(row => row.type === "Ingreso").reduce((sum, row) => sum + Number(row.amount || 0), 0) : 0;
  const cashOutgoing = tab === "caja" ? filteredRows.filter(row => row.type === "Egreso").reduce((sum, row) => sum + Number(row.amount || 0), 0) : 0;
  const cashNet = cashIncoming - cashOutgoing;
  const exportFile = async (format: "csv" | "xlsx") => { try { await downloadReport(filteredRows, columns, `Reporte_empresa_${tab}`, format, criteria); } catch { showError("No se pudo exportar", "Inténtalo nuevamente."); } };
  const exportBanks = async () => { try { await downloadReport(report.banks, [{ key: "bankName", label: "Cuenta" }, { key: "accountNumber", label: "Número" }, { key: "status", label: "Estado" }, { key: "opening", label: "Saldo al inicio", money: true }, { key: "closing", label: "Saldo al cierre", money: true }, { key: "current", label: "Saldo actual", money: true }], "Reporte_saldos_bancos", "xlsx", `Desde ${from || "inicio"} hasta ${to || "sin límite"}; todas las cuentas. Saldos reconstruidos con movimientos registrados.${limited ? " Vista limitada por permisos." : ""}${report.undatedBankMovements ? " Hay movimientos sin fecha; reconstrucción incompleta." : ""}`); } catch { showError("No se pudo exportar", "Inténtalo nuevamente."); } };
  const invalid = Boolean(from && to && from > to);
  return <div ref={root} className="w-full min-w-0 max-w-full space-y-4 text-xs">
    {tab !== "pagos" && limited &&
      <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800">Vista parcial según los permisos de tu perfil.</p>}
    <section className="w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          {isStandalone && (
            <a href="/finanzas?sub=reportes" className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 print:hidden">
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Todos los reportes</span>
            </a>
          )}
          <h2 className="text-base font-semibold">{isStandalone ? tabTitles[tab] : "Reportes de la empresa"}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {!isStandalone && (tab === "caja" || tab === "clientes") && (
            <a
              href={`/finanzas?sub=reportes&reporte=${tab}&vista=solo`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-[#004ac6] hover:bg-blue-100"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Abrir en ventana propia</span>
            </a>
          )}
          {canExport && tab !== "clientes" && tab !== "detalle" && tab !== "pagos" && (
            <>
              <button type="button" disabled={invalid} className={button} onClick={() => void exportFile("xlsx")}>Excel</button>
              <button type="button" disabled={invalid} className={button} onClick={() => void exportFile("csv")}>CSV</button>
              <button type="button" disabled={invalid} className={button} onClick={() => printHtmlElement(root.current, isStandalone ? tabTitles[tab] : "Reporte de empresa", "a4", { orientation: "landscape", report: true })}>Imprimir / PDF</button>
            </>
          )}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-3 print:hidden">
        <label className="grid gap-1 font-semibold">Desde<input aria-label="Reportes desde" type="date" value={from} onChange={event => onPeriodChange(event.target.value, to)} className={field} /></label>
        <label className="grid gap-1 font-semibold">Hasta<input aria-label="Reportes hasta" type="date" value={to} onChange={event => onPeriodChange(from, event.target.value)} className={field} /></label>
        <button type="button" className={button} onClick={() => {
          const monthStart = getEcuadorDate().slice(0, 7) + "-01";
          const monthEnd = addDays(addMonthsSafely(monthStart, 1), -1);
          onPeriodChange(monthStart, monthEnd);
        }}>Este mes</button>
        <button type="button" className={button} onClick={() => {
          const year = getEcuadorDate().slice(0, 4);
          onPeriodChange(`${year}-01-01`, `${year}-12-31`);
        }}>Este año</button>
        <button type="button" className={button} onClick={() => onPeriodChange("", "")}>Todo el historial</button>
      </div>
      {tab !== "pagos" && <p className="mt-3 hidden text-slate-500 print:block">{criteria}</p>}
    </section>
    {!isStandalone && (
      <nav className="flex min-w-0 max-w-full gap-2 overflow-x-auto pb-1 sm:flex-wrap print:hidden" aria-label="Secciones de reportes">{([ ["resumen", "Resultados"], ["clientes", "Clientes y servicios"], ["ventas", "Ventas"], ["compras", "Compras"], ["gastos", "Gastos"], ["pagos", "Pagos recibidos"], ["caja", "Caja y bancos"], ["detalle", "Detalle financiero"] ] as [Tab, string][]).map(([id, label]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => { setTab(id); setStatus(""); setSearch(""); setBankFilter(""); setSelectedBankId(null); }} className={cn(button, "shrink-0", tab === id && "border-blue-600 bg-blue-50 text-[#004ac6]")}>{label}</button>)}</nav>
    )}
    {invalid ? <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-700">La fecha Desde no puede ser posterior a Hasta.</p> : tab === "pagos" ? <ReceivedPaymentsReport from={from} to={to} /> : tab === "clientes" ? <ClientCommercialReport from={from} to={to} /> : tab === "detalle" ? <><p className="text-slate-500">Los movimientos y documentos respetan el período. Las cuentas por cobrar y pagar de este detalle muestran el saldo actual de los documentos del período; el resumen global incluye toda la cartera actual.</p>{children}</> : <>
      {tab === "resumen" && <>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 print:grid-cols-4 tabular-nums">{[["Ventas netas sin IVA", report.netSales], ["Gastos registrados", report.opex], [`Resultado operativo ${partial ? "parcial" : "estimado"}`, canCosts ? report.operatingResult : null], ["Flujo neto de caja", report.cashFlow]].map(([label, value]) => <div key={String(label)} className="min-w-0 rounded-xl border border-slate-200 bg-white p-4"><p className="text-slate-500">{label}</p><strong className={`mt-2 block text-xl [overflow-wrap:anywhere] ${typeof value === "number" && value < 0 ? "text-rose-700" : "text-[#004ac6]"}`}>{typeof value === "number" ? `$${value.toFixed(2)}` : "Sin permiso de costos"}</strong></div>)}</div>
        <div className="rounded-xl border border-slate-200 bg-white p-4"><h3 className="font-semibold">Saldos globales actuales · {getEcuadorDate()}</h3><div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 tabular-nums">{[["Clientes por cobrar", report.receivables], ["Proveedores por pagar", report.payables], ["Saldo a favor de clientes", report.availableCredit], ["Bancos y cajas", canViewBalances ? report.liquidity : "Restringido"]].map(([label, value]) => <p key={String(label)}>{label}<strong className="mt-1 block">{typeof value === "number" ? `$${value.toFixed(2)}` : value}</strong></p>)}</div></div>
        <details className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-slate-600 print:hidden">
          <summary className="cursor-pointer font-semibold text-slate-800">{partial ? "Resultado parcial · Ver criterios" : "Ver criterios de cálculo"}</summary>
          <div className="mt-2 space-y-2">
            <p>El resultado operativo resta costos de ventas, compras directas y gastos. Las ventas y compras se expresan sin IVA, y la nota de venta vinculada a una factura SRI se cuenta una vez.</p>
            <p>Los anticipos se reflejan en el flujo de caja. Los saldos globales corresponden al día indicado. En Caja y bancos puedes consultar los saldos del período.</p>
            {partial && <ul className="list-disc space-y-1 pl-5 text-amber-900">
              {report.missingCosts > 0 && <li>{report.missingCosts} partidas vendidas sin costo registrado.</li>}
              {report.unknownPurchases > 0 && <li>{report.unknownPurchases} compras sin clasificación de inventario.</li>}
              {report.duplicateExpenses > 0 && <li>{report.duplicateExpenses} posibles gastos duplicados en Compras.</li>}
              {report.needsExpenseReview && <li>Hay costos referenciales de servicios pendientes de revisar con los gastos y compras directas.</li>}
            </ul>}
          </div>
        </details>
      </>}
      {tab === "caja" && (
        <div className="grid gap-3 grid-cols-2 xl:grid-cols-4 print:grid-cols-4 tabular-nums">
          <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-slate-500">Entradas filtradas</p>
            <strong className="mt-1.5 block text-lg font-mono text-emerald-700 [overflow-wrap:anywhere]">${cashIncoming.toFixed(2)}</strong>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-slate-500">Salidas filtradas</p>
            <strong className="mt-1.5 block text-lg font-mono text-rose-700 [overflow-wrap:anywhere]">${cashOutgoing.toFixed(2)}</strong>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-slate-500">Flujo neto filtrado</p>
            <strong className={`mt-1.5 block text-lg font-mono [overflow-wrap:anywhere] ${cashNet < 0 ? "text-rose-700" : "text-[#004ac6]"}`}>${cashNet.toFixed(2)}</strong>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-slate-500">Saldo actual bancos y cajas</p>
            <strong className="mt-1.5 block text-lg font-mono text-[#004ac6] [overflow-wrap:anywhere]">
              {canViewBalances ? `$${report.liquidity.toFixed(2)}` : "Restringido"}
            </strong>
          </div>
        </div>
      )}
      <section className="w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex flex-wrap gap-2 print:hidden">
          <input aria-label="Buscar en reporte de empresa" placeholder="Buscar en este reporte" value={search} onChange={event => setSearch(event.target.value)} className={`${field} flex-1 min-w-44`} />
          {states.length > 0 && (
            <select aria-label="Estado del reporte" value={status} onChange={event => setStatus(event.target.value)} className={field}>
              <option value="">{tab === "caja" ? "Todos los movimientos" : "Todos los estados"}</option>
              {states.map(value => <option key={value}>{value}</option>)}
            </select>
          )}
          {tab === "caja" && bankNamesInTab.length > 0 && (
            <select aria-label="Filtrar por cuenta bancaria o caja" value={bankFilter} onChange={event => setBankFilter(event.target.value)} className={field}>
              <option value="">Todas las cuentas</option>
              {bankNamesInTab.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          )}
        </div>
        <div className="w-full max-w-full overflow-hidden rounded-lg border border-slate-200">
          <div role="region" aria-label="Datos del reporte de empresa" tabIndex={0} className="w-full max-w-full overflow-x-auto">
            <table className="w-full min-w-[42rem] text-left print:min-w-0 print:table-fixed">
              <thead className="bg-[#f8f9ff] text-[#004ac6] border-b border-slate-200"><tr>{columns.map(column => <th scope="col" key={column.key} aria-sort={column.key === sortColumn ? "descending" : undefined} className="p-3 font-bold print:p-1">{column.label}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.map((row, index) => <tr key={String(row.id || index)} className={cn("hover:bg-[#f8f9ff]/70", paginatedTab ? documentsPage.printableRowClass(index) : undefined)}>
                  {columns.map(column => {
                    const value = row[column.key];
                    const display = column.money && typeof value === "number"
                      ? `$${value.toFixed(2)}`
                      : column.date && value ? String(value).slice(0, 10) : String(value ?? "—");
                    const emphasis = ["clientName", "supplierName", "total", "amount"].includes(column.key);
                    const isStatus = ["status", "paymentStatus"].includes(column.key);
                    return <td key={column.key} className={cn("p-3 align-top [overflow-wrap:anywhere] print:break-words print:p-1", emphasis && "ui-emphasis")}>
                      {isStatus ? <Badge>{display}</Badge> : display}
                    </td>;
                  })}
                </tr>)}
                {!filteredRows.length && <tr><td colSpan={columns.length} className="p-8 text-center">Sin registros con estos filtros.</td></tr>}
              </tbody>
            </table>
          </div>
          {paginatedTab && <DocumentTablePagination {...documentsPage.controls} />}
        </div>
        {tab !== "resumen" && <p className="mt-3 font-semibold">{filteredRows.length} registro(s) · {tab === "caja" ? <>Entradas: ${cashIncoming.toFixed(2)} · Salidas: ${cashOutgoing.toFixed(2)} · Neto: ${cashNet.toFixed(2)}</> : <>Total filtrado: ${filteredRows.reduce((sum, row) => sum + Number(row.total ?? row.amount ?? 0), 0).toFixed(2)}</>}</p>}
      </section>
      {tab === "caja" && report.undatedBankMovements > 0 && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-900">Hay {report.undatedBankMovements} movimiento(s) bancario(s) sin fecha válida. Los saldos históricos requieren conciliación.</p>}
      {tab === "caja" && canViewBalances && (
        <section className="w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-white p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Saldos de bancos y cajas del período</h3>
            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <a
                href="/finanzas?sub=bancos"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-[#004ac6] hover:bg-blue-50"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Administrar bancos</span>
              </a>
              {canExport && <button type="button" className={button} onClick={() => void exportBanks()}>Excel de saldos</button>}
            </div>
          </div>
          <p className="mb-3 text-slate-500">Reconstrucción desde el saldo actual y los movimientos registrados, incluidas transferencias y ajustes. Haz clic en una cuenta para ver su detalle individual.</p>
          <div className="w-full max-w-full overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[36rem] text-left">
              <thead className="bg-[#f8f9ff] text-[#004ac6] border-b border-slate-200">
                <tr>
                  <th className="p-2.5 font-bold">Cuenta</th>
                  <th className="p-2.5 font-bold">Estado</th>
                  <th className="p-2.5 font-bold text-right">Al inicio</th>
                  <th className="p-2.5 font-bold text-right">Al cierre</th>
                  <th className="p-2.5 font-bold text-right">Actual</th>
                  <th className="p-2.5 font-bold text-right print:hidden">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.banks.map(bank => (
                  <tr key={bank.id} className="hover:bg-[#f8f9ff]/70">
                    <td className="p-2.5">
                      <button
                        type="button"
                        onClick={() => setSelectedBankId(bank.id)}
                        className="text-left font-semibold text-[#004ac6] hover:underline cursor-pointer"
                      >
                        {bank.bankName} · {bank.accountNumber}
                      </button>
                    </td>
                    <td className="p-2.5"><Badge>{bank.status}</Badge></td>
                    <td className="p-2.5 text-right font-mono">${bank.opening.toFixed(2)}</td>
                    <td className="p-2.5 text-right font-mono">${bank.closing.toFixed(2)}</td>
                    <td className="p-2.5 text-right font-mono font-bold text-[#004ac6]">${bank.current.toFixed(2)}</td>
                    <td className="p-2.5 text-right print:hidden">
                      <button
                        type="button"
                        onClick={() => setSelectedBankId(bank.id)}
                        title="Ver detalle de esta cuenta"
                        aria-label={`Ver detalle de ${bank.bankName}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-[#004ac6] hover:bg-blue-50 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {selectedBank && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 print:hidden"
          onClick={() => setSelectedBankId(null)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="bank-report-modal-title"
            onClick={event => event.stopPropagation()}
            className="max-h-[90dvh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 bg-[#004ac6] px-5 py-4 text-white">
              <div className="min-w-0">
                <h3 id="bank-report-modal-title" className="text-sm font-bold text-white truncate">
                  {selectedBank.bankName} · {selectedBank.accountNumber}
                </h3>
                <p className="text-[11px] text-blue-100">Estado: {selectedBank.status} · Movimientos en el período: {selectedBankMovements.length}</p>
              </div>
              <button
                type="button"
                aria-label="Cerrar"
                onClick={() => setSelectedBankId(null)}
                className="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-4 p-5 text-xs">
              <div className="grid grid-cols-3 gap-3 tabular-nums">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <span className="text-slate-500 block">Saldo al inicio</span>
                  <strong className="mt-1 block text-sm font-mono">${selectedBank.opening.toFixed(2)}</strong>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <span className="text-slate-500 block">Saldo al cierre</span>
                  <strong className="mt-1 block text-sm font-mono">${selectedBank.closing.toFixed(2)}</strong>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <span className="text-slate-500 block">Saldo actual</span>
                  <strong className="mt-1 block text-sm font-mono text-[#004ac6]">${selectedBank.current.toFixed(2)}</strong>
                </div>
              </div>
              <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200">
                <table className="w-full text-left">
                  <thead className="sticky top-0 bg-[#f8f9ff] text-[#004ac6] border-b border-slate-200">
                    <tr>
                      <th className="p-2.5 font-bold">Fecha</th>
                      <th className="p-2.5 font-bold">Tipo</th>
                      <th className="p-2.5 font-bold">Concepto</th>
                      <th className="p-2.5 font-bold text-right">Importe</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedBankMovements.length === 0 ? (
                      <tr><td colSpan={4} className="p-6 text-center text-slate-500">Sin movimientos registrados para esta cuenta en el período.</td></tr>
                    ) : selectedBankMovements.map((m, idx) => (
                      <tr key={String(m.id || idx)}>
                        <td className="p-2.5 whitespace-nowrap tabular-nums">{String(m.date || "").slice(0, 10) || "—"}</td>
                        <td className="p-2.5"><Badge>{m.type === "ingreso" ? "Ingreso" : "Egreso"}</Badge></td>
                        <td className="p-2.5 [overflow-wrap:anywhere]">{m.description || "—"}</td>
                        <td className={`p-2.5 text-right font-mono font-semibold whitespace-nowrap ${m.type === "ingreso" ? "text-emerald-700" : "text-rose-700"}`}>
                          {m.type === "ingreso" ? "+" : "-"}${Number(m.amount || 0).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setBankFilter(selectedBank.bankName);
                    setSelectedBankId(null);
                  }}
                  className={button}
                >
                  Filtrar tabla por esta cuenta
                </button>
                <button type="button" onClick={() => setSelectedBankId(null)} className="rounded-lg bg-[#004ac6] hover:bg-[#003da6] px-4 py-2 text-xs font-bold text-white cursor-pointer">
                  Cerrar
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </>}
  </div>;
}
