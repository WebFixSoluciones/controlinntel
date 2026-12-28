"use client";

import React, { useState, useMemo } from "react";
import Link from "next/link";
import { useApp } from "@/lib/state";
import { getEcuadorDate, diffInCalendarDays } from "@/lib/date-utils";
import { ArrowRight, Globe, ShieldCheck, Clock, Server, AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/Badge";

export function ExpirationsTimeline() {
  const { policies, hostingDomains, clientServices, clients } = useApp();
  const [activeTab, setActiveTab] = useState<"arcotel" | "hosting">("hosting");
  const today = getEcuadorDate();

  // Integración de servicios anuales, hosting y dominios activos desde la ficha del cliente
  const clientServiceExpirations = useMemo(() => {
    return clientServices
      .filter((s) => {
        if (s.status !== "activo" && s.status !== "por_renovar") return false;
        if (s.contractDuration === "indefinido") return false;
        const client = clients.find((c) => c.id === s.clientId);
        if (!client || client.status === "retirado") return false;
        const isAnnualOrHosting =
          s.serviceCategory === "hosting" ||
          s.serviceCategory === "dominio" ||
          s.billingFrequency === "anual" ||
          s.planName.toLowerCase().includes("hosting") ||
          s.planName.toLowerCase().includes("dominio");
        return isAnnualOrHosting && (s.nextRenewalDate || s.contractEndDate);
      })
      .map((s) => {
        const hasContractEnd = Boolean(s.contractEndDate && s.contractDuration !== "indefinido");
        const targetDate =
          hasContractEnd && s.nextRenewalDate
            ? (s.contractEndDate! < s.nextRenewalDate ? s.contractEndDate! : s.nextRenewalDate)
            : (s.nextRenewalDate || s.contractEndDate || today);
        const days = diffInCalendarDays(today, targetDate);
        const client = clients.find((c) => c.id === s.clientId);
        const serviceType: "hosting" | "dominio" =
          s.serviceCategory === "dominio" || s.planName.toLowerCase().includes("dominio")
            ? "dominio"
            : "hosting";

        return {
          id: s.id,
          domainOrService: s.planName,
          clientName: client?.businessName || client?.tradeName || "Cliente Corporativo",
          daysUntilExpiration: days,
          serviceType,
          clientId: s.clientId,
          status: (days < 0 ? "vencido" : days <= 15 ? "por_vencer" : "vigente") as "vencido" | "por_vencer" | "vigente",
        };
      });
  }, [clientServices, clients, today]);

  const combinedHostingList = useMemo(() => {
    const list = [...hostingDomains, ...clientServiceExpirations];
    const seen = new Set<string>();
    const unique = list.filter((item) => {
      const key = `${item.domainOrService}-${item.clientName}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return unique.sort((a, b) => a.daysUntilExpiration - b.daysUntilExpiration);
  }, [hostingDomains, clientServiceExpirations]);

  const urgentHostingCount = combinedHostingList.filter(
    (h) => h.status === "por_vencer" || h.status === "vencido" || h.daysUntilExpiration <= 30
  ).length;

  return (
    <div className="p-4 rounded-xl bg-white border border-[#e2e8f0] shadow-2xs flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between pb-2.5 border-b border-[#f1f5f9]">
          <div className="flex items-center gap-1.5 bg-[#f1f5f9] p-0.5 rounded-lg text-xs font-bold">
            <button
              onClick={() => setActiveTab("hosting")}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                activeTab === "hosting"
                  ? "bg-white text-[#004ac6] shadow-xs"
                  : "text-[#737686] hover:text-[#0b1c30]"
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>Hosting & Dominios</span>
              {urgentHostingCount > 0 && (
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
              )}
            </button>
            <button
              onClick={() => setActiveTab("arcotel")}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                activeTab === "arcotel"
                  ? "bg-white text-[#004ac6] shadow-xs"
                  : "text-[#737686] hover:text-[#0b1c30]"
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Pólizas</span>
            </button>
          </div>
        </div>

        {activeTab === "hosting" ? (
          <div className="mt-3 space-y-2">
            {combinedHostingList.length === 0 ? (
              <p className="text-xs text-[#737686] italic py-4 text-center">
                Sin servicios de hosting o dominios por vencer.
              </p>
            ) : (
              combinedHostingList.slice(0, 4).map((item) => {
                const isExpired = item.daysUntilExpiration < 0;
                const isUrgent = item.daysUntilExpiration >= 0 && item.daysUntilExpiration <= 15;
                const isWarning = item.daysUntilExpiration > 15 && item.daysUntilExpiration <= 30;

                return (
                  <div
                    key={item.id}
                    className="p-2.5 rounded-xl bg-[#f8f9ff] border border-[#e2e8f0] flex items-center justify-between gap-2.5 text-xs hover:border-[#bfdbfe] transition"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {item.serviceType === "hosting" ? (
                          <Server className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                        ) : (
                          <Globe className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                        )}
                        <span className="font-bold text-[#0b1c30] truncate block">
                          {item.domainOrService}
                        </span>
                      </div>
                      <div className="ui-emphasis text-[10px] text-[#737686] truncate mt-0.5">
                        {item.clientName}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <Badge
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          isExpired
                            ? "bg-rose-100 text-rose-800 border border-rose-300 font-extrabold"
                            : isUrgent
                            ? "bg-amber-100 text-amber-900 border border-amber-300 font-extrabold animate-pulse"
                            : isWarning
                            ? "bg-amber-50 text-amber-800 border border-amber-200"
                            : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                        }`}
                      >
                        {isExpired ? (
                          <AlertCircle className="w-2.5 h-2.5" />
                        ) : (
                          <Clock className="w-2.5 h-2.5" />
                        )}
                        <span>
                          {isExpired
                            ? `Vencido (${Math.abs(item.daysUntilExpiration)}d)`
                            : item.daysUntilExpiration === 0
                            ? "Vence Hoy"
                            : `${item.daysUntilExpiration}d`}
                        </span>
                      </Badge>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div className="mt-3 space-y-2">
            {policies.length === 0 ? (
              <p className="text-xs text-[#737686] italic py-4 text-center">
                Sin pólizas pendientes.
              </p>
            ) : (
              policies
                .map((p) => {
                  const daysLeft = p.expirationDate ? diffInCalendarDays(today, p.expirationDate) : 999;
                  const client = p.clientId ? clients.find((c) => c.id === p.clientId) : undefined;
                  return { p, daysLeft, client };
                })
                .filter((item) => !item.client || item.client.status !== "retirado")
                .sort((a, b) => a.daysLeft - b.daysLeft)
                .slice(0, 4)
                .map(({ p, daysLeft, client }) => {
                  const isExpired = daysLeft < 0;
                  const isWarning = daysLeft >= 0 && daysLeft <= 30;
                  return (
                    <div
                      key={p.id}
                      className="p-2.5 rounded-xl bg-[#f8f9ff] border border-[#e2e8f0] flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-bold text-[#0b1c30] block truncate">{p.policyNumber}</span>
                        <span className="text-[11px] text-[#737686] block truncate">
                          {client ? `${client.businessName} · ` : ""}{p.insuranceCompany}
                        </span>
                      </div>

                      <Badge
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                          isExpired
                            ? "bg-rose-50 text-rose-800 border border-rose-200"
                            : isWarning
                            ? "bg-amber-50 text-amber-800 border border-amber-200"
                            : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                        }`}
                      >
                        {isExpired ? "Vencida" : isWarning ? "Por Vencer" : "Vigente"}
                      </Badge>
                    </div>
                  );
                })
            )}
          </div>
        )}
      </div>

      <div className="pt-2.5 border-t border-[#f1f5f9] text-center mt-2.5">
        <Link
          href="/clientes"
          className="text-xs font-bold text-[#004ac6] hover:underline inline-flex items-center gap-1"
        >
          <span>Ver todos los clientes y servicios</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>
    </div>
  );
}
