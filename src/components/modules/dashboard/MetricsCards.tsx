"use client";

import React from "react";
import Link from "next/link";
import { canAccessModule, canAccessSubmodule } from "@/lib/permissions";
import { useApp } from "@/lib/state";
import { monthlyCashSummary } from "@/lib/commercial-core";
import { formatDateEC, getEcuadorDate } from "@/lib/date-utils";
import { Users, Banknote, Receipt, CreditCard } from "lucide-react";
import { Badge } from "@/components/ui/Badge";

export function MetricsCards() {
  const { clients, financialMovements, currentUser } = useApp();

  const activeClients = clients.filter((c) => c.status === "activo").length;
  const today = getEcuadorDate();
  const { ingresos, egresos, neto } = monthlyCashSummary(financialMovements, today).at(-1)!;
  const isNetNegative = neto < 0;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {/* 1. Clientes Activos */}
      <div className="p-4 rounded-xl bg-white border border-[#e2e8f0] shadow-lumina-card flex flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-[#737686] uppercase tracking-wider">
            Clientes Activos
          </span>
          <div className="w-8 h-8 rounded-lg bg-[#eff4ff] text-[#004ac6] flex items-center justify-center">
            <Users className="w-4 h-4" />
          </div>
        </div>
        <div className="mt-2 flex items-baseline gap-2.5">
          <span className="text-2xl font-black text-[#0b1c30] tracking-tight font-tnum">
            {activeClients}
          </span>
          <Badge className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#ecfdf5] text-[#065f46] flex items-center gap-1 border border-[#a7f3d0]">
            Actuales
          </Badge>
        </div>
      </div>

      {canAccessModule(currentUser, "finanzas") && <>
      {/* 2. Ingresos Mensuales */}
      <div className="p-4 rounded-xl bg-white border border-[#e2e8f0] shadow-lumina-card flex flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-[#737686] uppercase tracking-wider">
            Ingresos de caja del mes
          </span>
          <div className="w-8 h-8 rounded-lg bg-[#eff4ff] text-[#004ac6] flex items-center justify-center">
            <Banknote className="w-4 h-4" />
          </div>
        </div>
        <div className="mt-2 flex items-baseline gap-2.5">
          <span className="text-2xl font-black text-[#0b1c30] tracking-tight font-tnum">
            ${ingresos.toLocaleString("es-EC", { minimumFractionDigits: 2 })}
          </span>
          <Badge className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#ecfdf5] text-[#065f46] flex items-center gap-1 border border-[#a7f3d0]">
            Registrados
          </Badge>
        </div>
      </div>

      {/* 3. Egresos de caja */}
      <div className="p-4 rounded-xl bg-white border border-[#e2e8f0] shadow-lumina-card flex flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-[#737686] uppercase tracking-wider">
            Egresos de caja del mes
          </span>
          <div className="w-8 h-8 rounded-lg bg-[#fef2f2] text-[#ef4444] flex items-center justify-center">
            <Receipt className="w-4 h-4" />
          </div>
        </div>
        <div className="mt-2 flex items-baseline gap-2.5">
          <span className="text-2xl font-black text-[#0b1c30] tracking-tight font-tnum">
            ${egresos.toLocaleString("es-EC", { minimumFractionDigits: 2 })}
          </span>
        </div>
      </div>

      {/* 4. Flujo neto */}
      <div className="p-4 rounded-xl bg-white border border-[#e2e8f0] shadow-lumina-card flex flex-col justify-between">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-[#737686] uppercase tracking-wider">
            Flujo neto del mes
          </span>
          <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${
            isNetNegative ? "bg-[#fef2f2] text-[#ef4444]" : "bg-[#ecfdf5] text-[#10B981]"
          }`}>
            <CreditCard className="w-4 h-4" />
          </div>
        </div>
        <div className="mt-2 flex items-baseline gap-2.5">
          <span className={`text-2xl font-black tracking-tight font-tnum ${
            isNetNegative ? "text-[#ef4444]" : "text-[#10B981]"
          }`}>
            {isNetNegative ? "-" : ""}${Math.abs(neto).toLocaleString("es-EC", { minimumFractionDigits: 2 })}
          </span>
          <Badge className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
            isNetNegative
              ? "bg-[#fef2f2] text-[#991b1b] border-[#fecaca]"
              : "bg-[#ecfdf5] text-[#065f46] border-[#a7f3d0]"
          }`}>
            {isNetNegative ? "Negativa" : "Positiva"}
          </Badge>
        </div>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
          <span>Corte al {formatDateEC(today)} · Quito</span>
          {canAccessSubmodule(currentUser, "finanzas", "reportes") &&
            <Link href="/finanzas?sub=reportes&reporte=caja&periodo=mes" className="font-semibold text-[#004ac6] hover:underline">Ver Caja y bancos</Link>}
        </div>
      </div>
      </>}
    </div>
  );
}
