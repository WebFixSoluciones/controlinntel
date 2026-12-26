"use client";

import { useRef, useState } from "react";
import { ExternalLink, Eye, X } from "lucide-react";
import { useApp } from "@/lib/state";
import { clientCommercialRows, reportSearchText } from "@/lib/company-reporting";
import { getEcuadorDate } from "@/lib/date-utils";
import { canAccessModule, canUser, canViewServicePrices } from "@/lib/permissions";
import { canReadCollection } from "@/lib/persistence-contracts";
import { downloadReport } from "@/lib/report-export";
import { printHtmlElement } from "@/lib/print-service";
import { useToast } from "@/lib/toast-context";
import { DocumentTablePagination, useDocumentPagination } from "@/components/ui/DocumentTablePagination";
import { Badge } from "@/components/ui/Badge";

const field = "min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs";
const button = "rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-50 cursor-pointer";

export function ClientCommercialReport({ clientId, from: controlledFrom, to: controlledTo }: { clientId?: string; from?: string; to?: string }) {
  const source = useApp(), { showError } = useToast();
  const [localFrom, setFrom] = useState(""), [localTo, setTo] = useState("");
  const from = controlledFrom ?? localFrom, to = controlledTo ?? localTo;
  const [search, setSearch] = useState(""), [status, setStatus] = useState(""), [balance, setBalance] = useState(""), [service, setService] = useState("");
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const printRef = useRef<HTMLDivElement>(null);
  const financial = Boolean(source.currentUser && canReadCollection(source.currentUser, "monthlyCharges"));
  const prices = canViewServicePrices(source.currentUser);
  const canExport = canUser(source.currentUser, "finanzas", "canExportReports");
  const canOpenClientProfile = Boolean(source.currentUser && canAccessModule(source.currentUser, "abonados"));
  const rows = clientCommercialRows(source, from, to).filter(row => (!clientId || row.id === clientId) &&
    (!status || row.status === status) && (!service || row.services.some(item => item.planName === service)) &&
    (!balance || balance === "deuda" && row.pending > 0 || balance === "sin_deuda" && row.pending === 0 || balance === "favor" && row.credit > 0) &&
    reportSearchText(`${row.name} ${row.tradeName} ${row.ruc} ${row.services.map(item => item.planName).join(" ")}`).includes(reportSearchText(search)));
  const serviceNames = [...new Set((source.clientServices || []).filter(item => !clientId || item.clientId === clientId).map(item => item.planName))].sort();
  const criteria = `Desde: ${from || "inicio"}; hasta: ${to || "sin límite"}; búsqueda: ${search || "todas"}; estado: ${status || "todos"}; saldo: ${balance || "todos"}; servicio: ${service || "todos"}; saldos actuales al ${getEcuadorDate()}`;
  const columns = [{ key: "name", label: "Cliente" }, { key: "tradeName", label: "Nombre comercial" }, { key: "ruc", label: "RUC / CI" }, { key: "status", label: "Estado" }, { key: "servicesText", label: "Servicios actuales" },
    ...(financial && prices ? [{ key: "monthlyFee", label: "Tarifa mensual equiv. (IVA)", money: true }] : []),
    ...(financial ? [{ key: "charged", label: "Vendido en período", money: true }, { key: "paid", label: "Cobros en período", money: true }, { key: "pending", label: "Deuda actual", money: true }, { key: "periodPending", label: "Pendiente período", money: true }, { key: "credit", label: "Saldo a favor", money: true }] : [])];
  const exportRows = rows.map(row => ({ ...row, servicesText: row.services.map(item => `${item.planName} (${item.status}${financial && prices ? `, $${Number(item.priceConIva ?? Number(item.customPrice ?? item.basePrice ?? 0) * (1 + Number(item.ivaRate ?? 0) / 100)).toFixed(2)} por ciclo ${item.billingFrequency || "mensual"}` : ""})`).join("; ") }));
  const rowsPage = useDocumentPagination(exportRows, [clientId, from, to, search, status, balance, service]);
  const selectedRow = !clientId && selectedClientId ? exportRows.find(row => row.id === selectedClientId) || null : null;
  const columnWeights: Record<string, number> = { name: 18, tradeName: 12, ruc: 14, status: 8, servicesText: 30 };
  const totalWidth = columns.reduce((sum, column) => sum + (columnWeights[column.key] || 10), 0) + (!clientId ? 8 : 0);
  const exportFile = async (format: "csv" | "xlsx") => { try { await downloadReport(exportRows, columns, "Reporte_clientes", format, criteria); } catch { showError("No se pudo exportar", "Inténtalo nuevamente."); } };

  return (
    <section ref={printRef} className="w-full min-w-0 max-w-full overflow-hidden space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Reporte comercial de clientes</h3>
        {canExport && (
          <div className="flex flex-wrap gap-2 print:hidden">
            <button type="button" disabled={Boolean(from && to && from > to)} className={button} onClick={() => void exportFile("xlsx")}>Excel</button>
            <button type="button" disabled={Boolean(from && to && from > to)} className={button} onClick={() => void exportFile("csv")}>CSV</button>
            <button type="button" disabled={Boolean(from && to && from > to)} className={button} onClick={() => printHtmlElement(printRef.current, "Reporte de clientes", "a4", { orientation: "landscape", report: true })}>Imprimir / PDF</button>
          </div>
        )}
      </div>
      <p className="text-slate-500 break-words">{criteria}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 print:hidden">
        {controlledFrom === undefined && (
          <>
            <label className="grid gap-1">Desde<input aria-label="Clientes desde" type="date" value={from} onChange={event => setFrom(event.target.value)} className={field} /></label>
            <label className="grid gap-1">Hasta<input aria-label="Clientes hasta" type="date" value={to} onChange={event => setTo(event.target.value)} className={field} /></label>
          </>
        )}
        <input aria-label="Buscar clientes o servicios" placeholder="Cliente, RUC o servicio" value={search} onChange={event => setSearch(event.target.value)} className={field} />
        <select aria-label="Estado del cliente" value={status} onChange={event => setStatus(event.target.value)} className={field}>
          <option value="">Todos los estados</option>
          {["activo", "suspendido", "retirado", "inactivo", "en_instalacion"].map(value => <option key={value}>{value}</option>)}
        </select>
        {financial && (
          <select aria-label="Filtrar saldo del cliente" value={balance} onChange={event => setBalance(event.target.value)} className={field}>
            <option value="">Todos los saldos</option>
            <option value="deuda">Con deuda</option>
            <option value="sin_deuda">Sin deuda</option>
            <option value="favor">Con saldo a favor</option>
          </select>
        )}
        <select aria-label="Filtrar servicio del cliente" value={service} onChange={event => setService(event.target.value)} className={field}>
          <option value="">Todos los servicios</option>
          {serviceNames.map(name => <option key={name}>{name}</option>)}
        </select>
      </div>
      {from && to && from > to ? (
        <p role="alert" className="text-rose-700">La fecha Desde no puede ser posterior a Hasta.</p>
      ) : (
        <>
          {financial && (
            <div className="grid gap-2 grid-cols-2 md:grid-cols-3 2xl:grid-cols-6 print:grid-cols-3 tabular-nums">
              {[
                ["Clientes", rows.length],
                ["Vendido en el período", `$${rows.reduce((sum, row) => sum + row.charged, 0).toFixed(2)}`],
                ...(prices ? [["Tarifa mensual equivalente", `$${rows.reduce((sum, row) => sum + row.monthlyFee, 0).toFixed(2)}`]] : []),
                ["Cobros aplicados en período", `$${rows.reduce((sum, row) => sum + row.paid, 0).toFixed(2)}`],
                ["Deuda actual", `$${rows.reduce((sum, row) => sum + row.pending, 0).toFixed(2)}`],
                ["Saldo a favor actual", `$${rows.reduce((sum, row) => sum + row.credit, 0).toFixed(2)}`],
              ].map(([label, value]) => (
                <div key={String(label)} className="min-w-0 rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <p className="text-slate-500 truncate" title={String(label)}>{label}</p>
                  <strong className="mt-1 block text-sm [overflow-wrap:anywhere]">{value}</strong>
                </div>
              ))}
            </div>
          )}
          <p className="text-slate-500">
            Servicios, tarifa equivalente, deuda y saldo a favor muestran el estado actual. Ventas y cobros aplicados respetan las fechas seleccionadas; los cobros pueden incluir anticipos ya recibidos.
          </p>
          {financial && (from || to) && rows.some(row => row.undatedPaid > 0) && (
            <p className="rounded-lg bg-amber-50 p-3 text-amber-900">
              Hay ${rows.reduce((sum, row) => sum + row.undatedPaid, 0).toFixed(2)} de cobros históricos sin fecha. Se incluyen al consultar todo el historial, pero no se asignan a un período sin evidencia de la fecha.
            </p>
          )}
          <div className="w-full max-w-full overflow-hidden rounded-lg border border-slate-200">
            <div role="region" aria-label="Reporte de clientes" tabIndex={0} className="w-full max-w-full overflow-x-auto">
              <table style={{ minWidth: financial ? "64rem" : "44rem" }} className="w-full text-left print:min-w-0 print:table-fixed print:text-[8px]">
                <colgroup>
                  {columns.map(column => (
                    <col key={column.key} style={{ width: `${(columnWeights[column.key] || 10) / totalWidth * 100}%` }} />
                  ))}
                  {!clientId && <col style={{ width: `${8 / totalWidth * 100}%` }} className="print:hidden" />}
                </colgroup>
                <thead className="bg-[#f8f9ff] text-[#004ac6] border-b border-slate-200">
                  <tr>
                    {columns.map(column => (
                      <th scope="col" key={column.key} className="p-3 font-bold print:p-1">{column.label}</th>
                    ))}
                    {!clientId && <th scope="col" className="p-3 text-right font-bold print:hidden">Ventana</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {exportRows.map((row, index) => (
                    <tr key={row.id} className={`hover:bg-[#f8f9ff]/70 transition-colors ${rowsPage.printableRowClass(index)}`}>
                      {columns.map(column => {
                        const raw = row[column.key as keyof typeof row];
                        if (column.key === "name" && !clientId) {
                          return (
                            <td key={column.key} className="ui-emphasis p-3 align-top [overflow-wrap:anywhere] print:break-words print:p-1">
                              <button
                                type="button"
                                onClick={() => setSelectedClientId(row.id)}
                                className="text-left font-semibold text-[#004ac6] hover:underline cursor-pointer"
                                title="Ver detalle comercial del cliente"
                              >
                                {String(raw ?? "")}
                              </button>
                            </td>
                          );
                        }
                        if (column.key === "status") {
                          return (
                            <td key={column.key} className="p-3 align-top print:p-1">
                              <Badge>{String(raw ?? "")}</Badge>
                            </td>
                          );
                        }
                        return (
                          <td
                            key={column.key}
                            className={`p-3 align-top print:break-words print:p-1 ${column.money ? "ui-emphasis whitespace-nowrap font-mono" : "[overflow-wrap:anywhere]"} ${column.key === "tradeName" ? "ui-emphasis" : ""}`}
                          >
                            {column.money ? `$${Number(raw || 0).toFixed(2)}` : String(raw ?? "")}
                          </td>
                        );
                      })}
                      {!clientId && (
                        <td className="p-3 align-top text-right print:hidden">
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => setSelectedClientId(row.id)}
                              title="Ver detalle comercial en ventana"
                              aria-label={`Ver detalle comercial de ${row.name}`}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-[#004ac6] hover:bg-blue-50 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            {canOpenClientProfile && (
                              <a
                                href={`/clientes?id=${encodeURIComponent(row.id)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                title="Abrir ficha del cliente en nueva pestaña"
                                aria-label={`Abrir ficha de ${row.name} en nueva pestaña`}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-[#004ac6] hover:bg-blue-50"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                  {!rows.length && (
                    <tr>
                      <td colSpan={columns.length + (!clientId ? 1 : 0)} className="p-8 text-center text-slate-500">
                        No hay clientes con estos filtros.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {!clientId && <DocumentTablePagination {...rowsPage.controls} />}
          </div>
        </>
      )}

      {selectedRow && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 print:hidden"
          onClick={() => setSelectedClientId(null)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="client-report-modal-title"
            onClick={event => event.stopPropagation()}
            className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 bg-[#004ac6] px-5 py-4 text-white">
              <div className="min-w-0">
                <h3 id="client-report-modal-title" className="text-sm font-bold text-white truncate">
                  {selectedRow.name}
                </h3>
                <p className="text-[11px] text-blue-100 truncate">
                  {selectedRow.tradeName ? `${selectedRow.tradeName} · ` : ""}RUC / CI: {selectedRow.ruc || "—"} · Estado: {selectedRow.status}
                </p>
              </div>
              <button
                type="button"
                aria-label="Cerrar"
                onClick={() => setSelectedClientId(null)}
                className="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 p-5 text-xs">
              {financial && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 tabular-nums">
                  {prices && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <span className="text-slate-500 block">Tarifa mensual equiv. (IVA)</span>
                      <strong className="mt-1 block text-sm font-mono text-[#004ac6]">${selectedRow.monthlyFee.toFixed(2)}</strong>
                    </div>
                  )}
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <span className="text-slate-500 block">Vendido en período</span>
                    <strong className="mt-1 block text-sm font-mono text-slate-900">${selectedRow.charged.toFixed(2)}</strong>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <span className="text-slate-500 block">Cobros aplicados</span>
                    <strong className="mt-1 block text-sm font-mono text-emerald-700">${selectedRow.paid.toFixed(2)}</strong>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <span className="text-slate-500 block">Deuda actual total</span>
                    <strong className={`mt-1 block text-sm font-mono ${selectedRow.pending > 0 ? "text-amber-700" : "text-slate-900"}`}>
                      ${selectedRow.pending.toFixed(2)}
                    </strong>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <span className="text-slate-500 block">Pendiente del período</span>
                    <strong className="mt-1 block text-sm font-mono text-slate-900">${selectedRow.periodPending.toFixed(2)}</strong>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <span className="text-slate-500 block">Saldo a favor</span>
                    <strong className="mt-1 block text-sm font-mono text-[#004ac6]">${selectedRow.credit.toFixed(2)}</strong>
                  </div>
                </div>
              )}

              <div>
                <h4 className="font-bold text-[#0b1c30] mb-2">Servicios contratados ({selectedRow.services.length})</h4>
                {selectedRow.services.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-slate-500">
                    Este cliente no registra servicios activos en este momento.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {selectedRow.services.map(svc => {
                      const amount = Number(
                        svc.priceConIva ?? Number(svc.customPrice ?? svc.basePrice ?? 0) * (1 + Number(svc.ivaRate ?? 0) / 100)
                      );
                      return (
                        <li key={svc.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                          <div>
                            <div className="font-semibold text-slate-900">{svc.planName}</div>
                            <div className="text-[11px] text-slate-500">
                              Ciclo: {svc.billingFrequency || "mensual"} · Estado: {svc.status}
                            </div>
                          </div>
                          {financial && prices && (
                            <span className="font-mono font-bold text-[#004ac6]">${amount.toFixed(2)}</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3">
                <button type="button" onClick={() => setSelectedClientId(null)} className={button}>
                  Cerrar
                </button>
                {canOpenClientProfile && (
                  <a
                    href={`/clientes?id=${encodeURIComponent(selectedRow.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#004ac6] hover:bg-[#003da6] px-4 py-2 text-xs font-bold text-white shadow-xs"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Abrir ficha completa en nueva pestaña</span>
                  </a>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
