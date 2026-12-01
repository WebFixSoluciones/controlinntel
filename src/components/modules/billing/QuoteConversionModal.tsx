"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { CheckCircle2 } from "lucide-react";
import { addDays, calculateLines, CommercialValidationError } from "@/lib/commercial-core";
import { getEcuadorDate } from "@/lib/date-utils";
import { safeNumber } from "@/lib/print-service";
import { useApp } from "@/lib/state";
import type { ClientQuote, SriInvoice } from "@/types";

const fieldClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900";
const labelClass = "block text-xs font-semibold text-slate-700";

export function QuoteConversionModal({ quote, onClose, onSuccess }: {
  quote: ClientQuote;
  onClose: () => void;
  onSuccess: (invoice: SriInvoice) => void;
}) {
  const { bankAccounts, inventoryProducts, inventoryWarehouses, convertQuoteToInvoice } = useApp();
  const titleId = useId();
  const [paymentMethod, setPaymentMethod] = useState<SriInvoice["paymentMethod"]>("transferencia");
  const [bankAccountId, setBankAccountId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [creditDueDate, setCreditDueDate] = useState(() => addDays(getEcuadorDate(), 30));
  const [isConverting, setIsConverting] = useState(false);
  const [error, setError] = useState("");

  const pricing = useMemo(() => {
    try {
      return { total: calculateLines(quote.items).total, error: "" };
    } catch (cause) {
      return { total: undefined, error: cause instanceof CommercialValidationError ? cause.message : "Revisa las partidas de la cotización." };
    }
  }, [quote.items]);
  const productIds = new Set(Array.isArray(quote.items) ? quote.items.map(item => item?.productId) : []);
  const needsWarehouse = inventoryProducts.some(product => product.type !== "servicio" && product.tracksStock && productIds.has(product.id));
  const warehouses = inventoryWarehouses.filter(warehouse => warehouse.status !== "inactivo");
  const warehouse = warehouses.find(row => row.id === warehouseId) ?? warehouses.find(row => row.isDefault) ?? warehouses[0];
  const accounts = bankAccounts.filter(account => account.status === "activa");
  const isCredit = paymentMethod === "credito";
  const needsAccount = !isCredit && (pricing.total ?? 0) > 0;
  const canPayOnCredit = quote.clientId !== "cf-9999999999999";
  const ready = pricing.total !== undefined && (!needsWarehouse || warehouse) && (!needsAccount || accounts.some(account => account.id === bankAccountId));

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || pricing.total === undefined || isConverting) return;
    setIsConverting(true);
    setError("");
    try {
      const invoice = await convertQuoteToInvoice(quote.id, {
        paymentMethod,
        bankAccountId: needsAccount ? bankAccountId : undefined,
        warehouseId: needsWarehouse ? warehouse?.id : undefined,
        creditDueDate: isCredit ? creditDueDate : undefined,
        expectedTotal: pricing.total,
      });
      onSuccess(invoice);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo convertir la cotización.");
    } finally {
      setIsConverting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs">
      <form role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={confirm}
        className="max-h-[calc(100dvh-1.5rem)] w-full max-w-md space-y-4 overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-blue-50 text-[#004ac6]">
            <CheckCircle2 aria-hidden="true" className="size-5" />
          </span>
          <div>
            <h3 id={titleId} className="text-base font-bold text-slate-900">Convertir a Nota de Venta</h3>
            <p className="mt-1 text-xs text-slate-600">Cotización {quote.quoteNumber} · {quote.clientName}</p>
            {pricing.total !== undefined && <p className="mt-1 text-xs font-semibold text-slate-900">Total de la nota ${safeNumber(pricing.total)}</p>}
          </div>
        </div>

        <fieldset disabled={isConverting} className="space-y-3">
          {needsWarehouse && (
            <label className={labelClass}>
              Bodega de despacho
              <select className={`mt-1 ${fieldClass}`} value={warehouse?.id || ""} onChange={event => setWarehouseId(event.target.value)} required>
                {!warehouses.length && <option value="">No hay bodegas activas</option>}
                {warehouses.map(row => <option key={row.id} value={row.id}>{row.code ? `${row.name} (${row.code})` : row.name}</option>)}
              </select>
            </label>
          )}
          <label className={labelClass}>
            Forma de pago
            <select className={`mt-1 ${fieldClass}`} value={paymentMethod} onChange={event => {
              setPaymentMethod(event.target.value as SriInvoice["paymentMethod"]);
              setBankAccountId("");
            }}>
              <option value="transferencia">Transferencia</option>
              <option value="efectivo">Efectivo</option>
              <option value="tarjeta">Tarjeta</option>
              <option value="credito" disabled={!canPayOnCredit}>Crédito</option>
            </select>
          </label>
          {needsAccount && (
            <label className={labelClass}>
              Cuenta de recepción
              <select className={`mt-1 ${fieldClass}`} value={bankAccountId} onChange={event => setBankAccountId(event.target.value)} required>
                <option value="">{accounts.length ? "Selecciona una cuenta" : "No hay cuentas activas"}</option>
                {accounts.map(account => <option key={account.id} value={account.id}>{account.bankName} {account.accountNumber}</option>)}
              </select>
            </label>
          )}
          {isCredit && (
            <label className={labelClass}>
              Vencimiento del crédito
              <input className={`mt-1 ${fieldClass}`} type="date" min={getEcuadorDate()} required value={creditDueDate}
                onChange={event => setCreditDueDate(event.target.value)} />
            </label>
          )}
        </fieldset>

        {(error || pricing.error) && <p role="alert" className="text-xs font-semibold text-rose-700">{error || pricing.error}</p>}

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <button type="button" onClick={onClose} disabled={isConverting}
            className="rounded-lg px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50">
            Cancelar
          </button>
          <button type="submit" disabled={!ready || isConverting}
            className="rounded-lg bg-[#004ac6] px-4 py-2 text-xs font-bold text-white hover:bg-[#003da6] disabled:opacity-50">
            {isConverting ? "Emitiendo…" : "Confirmar y Emitir"}
          </button>
        </div>
      </form>
    </div>
  );
}
