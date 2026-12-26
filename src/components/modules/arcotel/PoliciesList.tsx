"use client";
import { ActionIconButton } from "@/components/ui/ActionIconButton";

import React, { useRef, useState } from "react";
import { useApp } from "@/lib/state";
import { useToast } from "@/lib/toast-context";
import { ShieldCheck, Plus, Clock, Download, Upload, FileText } from "lucide-react";
import { getEcuadorDate, diffInCalendarDays } from "@/lib/date-utils";
import { openStoredFile } from "@/lib/file-download";
import { compressImageFile, formatBytes, planUpload } from "@/lib/file-upload";
import { uploadStoredFile } from "@/lib/stored-file-upload";
import { Badge } from "@/components/ui/Badge";
import type { ArcotelPolicy } from "@/types";

interface PoliciesListProps {
  onOpenNewModal: () => void;
  onEditPolicy?: (policy: ArcotelPolicy) => void;
  clientId?: string;
  clientName?: string;
}

export function PoliciesList({ onOpenNewModal, onEditPolicy, clientId, clientName }: PoliciesListProps) {
  const { policies, clients, deletePolicy, updatePolicy } = useApp();
  const { showConfirm, showSuccess, showError } = useToast();
  const [uploadingPolicyId, setUploadingPolicyId] = useState<string | null>(null);
  const [downloadingPolicyId, setDownloadingPolicyId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingAttachPolicyRef = useRef<ArcotelPolicy | null>(null);

  // Aislamiento estricto por cliente: en ficha de cliente solo muestra las pólizas
  // cuyo clientId coincide exactamente (nunca hereda pólizas globales ni de otros clientes).
  const visiblePolicies = clientId ? policies.filter((p) => p.clientId === clientId) : policies;

  const handleDownloadPolicyFile = async (policy: ArcotelPolicy) => {
    if (!policy.pdfUrl || policy.pdfUrl === "#") {
      showError("Sin archivo adjunto", "Esta póliza aún no tiene un documento cargado. Usa el botón de carga para adjuntarlo.");
      return;
    }
    const downloadName = policy.fileName || `${policy.policyNumber}.pdf`;
    setDownloadingPolicyId(policy.id);
    try {
      await openStoredFile(policy.pdfUrl, downloadName);
      showSuccess("Descarga Iniciada", `Descargando: ${downloadName}`);
    } catch (error) {
      showError("No se pudo descargar", error instanceof Error ? error.message : "Vuelve a cargar el archivo original.");
    } finally {
      setDownloadingPolicyId(null);
    }
  };

  const handleTriggerAttachFile = (policy: ArcotelPolicy) => {
    pendingAttachPolicyRef.current = policy;
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  };

  const handleAttachFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetPolicy = pendingAttachPolicyRef.current;
    pendingAttachPolicyRef.current = null;
    if (!file || !targetPolicy) return;

    const plan = planUpload(file);
    if (!plan.ok) {
      showError("Archivo no permitido", plan.reason || "Selecciona un PDF, imagen o documento válido (máx. 15 MB).");
      return;
    }

    setUploadingPolicyId(targetPolicy.id);
    try {
      const prepared = plan.compress ? await compressImageFile(file) : file;
      const ownerClientId = targetPolicy.clientId || clientId;
      const stored = await uploadStoredFile(prepared, `arcotel/${ownerClientId || "global"}/polizas`);
      if (!stored.url || !stored.size) {
        throw new Error("El archivo no se almacenó correctamente. Intenta nuevamente.");
      }
      await updatePolicy(targetPolicy.id, {
        ...(ownerClientId ? { clientId: ownerClientId } : {}),
        pdfUrl: stored.url,
        fileName: prepared.name,
        fileSize: formatBytes(stored.size),
        byteSize: stored.size,
        sha256: stored.sha256,
      });
      showSuccess("Archivo Adjuntado", `Documento ${prepared.name} guardado en la póliza ${targetPolicy.policyNumber}.`);
    } catch (error) {
      showError("Error al cargar archivo", error instanceof Error ? error.message : "No se pudo subir el documento.");
    } finally {
      setUploadingPolicyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.doc,.xlsx,.xls"
        onChange={handleAttachFileSelected}
        className="hidden"
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0b1c30] tracking-tight flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-[#004ac6]" />
            Control Regulatorio de Pólizas & Títulos ARCOTEL
          </h1>
          {clientName && (
            <p className="text-xs text-[#737686] mt-0.5">
              Pólizas exclusivas de <strong className="text-[#0b1c30]">{clientName}</strong>
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenNewModal}
          className="flex items-center gap-2 px-4 py-2.5 bg-[#004ac6] hover:bg-[#003da6] text-white rounded-lg text-xs font-bold shadow-xs transition-all cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Registrar Póliza</span>
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[#e2e8f0] bg-white shadow-2xs">
        <table className="table-fixed w-full text-left text-xs border-collapse">
          <caption className="sr-only">Pólizas y garantías registradas para control ARCOTEL</caption>
          <thead className="bg-[#f8f9ff] text-[#004ac6] font-bold text-xs uppercase tracking-wider border-b border-[#e2e8f0]">
            <tr>
              <th scope="col" className="px-4 py-3.5 font-bold w-[20%]">Póliza / Código</th>
              <th scope="col" className="px-4 py-3.5 font-bold w-[16%]">Aseguradora</th>
              <th scope="col" className="px-4 py-3.5 font-bold w-[14%]">Cobertura</th>
              <th scope="col" className="px-4 py-3.5 font-bold w-[12%]">Monto asegurado</th>
              <th scope="col" className="px-4 py-3.5 font-bold w-[14%]">Vencimiento</th>
              <th scope="col" className="px-4 py-3.5 font-bold w-[12%]">Archivo</th>
              <th scope="col" className="px-4 py-3.5 font-bold w-[12%] text-right">Acciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#f1f5f9] text-[#0b1c30]">
            {visiblePolicies.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-5 py-10 text-center text-xs italic text-[#737686]">
                  No hay pólizas registradas aún{clientId ? " para este cliente" : ""}. Usa “Registrar Póliza” para añadir la primera.
                </td>
              </tr>
            ) : visiblePolicies.map((p) => {
              const daysLeft = diffInCalendarDays(getEcuadorDate(), p.expirationDate);
              const reminderThreshold = p.reminderDays && p.reminderDays > 0 ? p.reminderDays : 30;
              const dynamicStatus: "vencida" | "por_vencer" | "vigente" =
                daysLeft < 0 ? "vencida" : daysLeft <= reminderThreshold ? "por_vencer" : "vigente";
              const isUrgent = dynamicStatus === "por_vencer";
              const isExpired = dynamicStatus === "vencida";
              const hasFile = Boolean(p.pdfUrl && p.pdfUrl !== "#");
              const ownerClient = !clientId && p.clientId ? clients.find((c) => c.id === p.clientId) : undefined;

              return (
                <tr
                  key={p.id}
                  className={`hover:bg-[#f8f9ff] transition-colors ${
                    isUrgent ? "border-l-4 border-l-amber-500" : isExpired ? "border-l-4 border-l-rose-500" : ""
                  }`}
                >
                  <th scope="row" className="px-4 py-4 font-normal text-left">
                    <div className="font-bold text-slate-900 break-words">{p.policyNumber}</div>
                    <div className="mt-0.5 font-mono text-[10px] font-bold text-[#737686] break-words">
                      {p.titleGrantCode || "Sin código"}
                    </div>
                    {!clientId && (
                      <div className="mt-0.5 text-[10px] font-semibold text-slate-500 truncate">
                        {ownerClient ? ownerClient.businessName : p.clientId ? `Cliente ${p.clientId}` : "Registro global legado"}
                      </div>
                    )}
                  </th>
                  <td className="px-4 py-4 font-semibold text-slate-700 break-words">{p.insuranceCompany}</td>
                  <td className="px-4 py-4 font-bold uppercase text-[11px] text-slate-600">
                    <div>{p.policyType.replace(/_/g, " ")}</div>
                    <Badge className={`mt-1 inline-flex rounded-md border px-2 py-0.5 text-[9px] font-bold uppercase ${
                      isUrgent
                        ? "border-amber-200 bg-amber-50 text-amber-800"
                        : isExpired
                        ? "border-rose-200 bg-rose-50 text-rose-800"
                        : "border-emerald-200 bg-emerald-50 text-emerald-800"
                    }`}>
                      {dynamicStatus.replace("_", " ")}
                    </Badge>
                  </td>
                  <td className="px-4 py-4 font-mono font-bold tabular-nums text-[#004ac6]">
                    ${p.insuredAmount.toLocaleString("es-EC", { minimumFractionDigits: 2 })} USD
                  </td>
                  <td className={`px-4 py-4 font-bold ${isUrgent ? "text-amber-700" : isExpired ? "text-rose-600" : "text-[#0b1c30]"}`}>
                    <div>{p.expirationDate}</div>
                    <div className="mt-0.5 flex items-center gap-1 text-[10px] text-[#737686]">
                      <Clock className="size-3" />
                      {daysLeft < 0
                        ? `Vencida hace ${Math.abs(daysLeft)} días`
                        : daysLeft === 0
                        ? "Vence hoy"
                        : `Quedan ${daysLeft} días`}
                    </div>
                    <div className="mt-0.5 text-[10px] font-medium text-slate-400">
                      Alerta: {reminderThreshold} días antes
                    </div>
                  </td>
                  <td className="px-4 py-4">
                    {hasFile ? (
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                          <FileText className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate" title={p.fileName || "Documento adjunto"}>
                            {p.fileName || "Póliza adjunta"}
                          </span>
                        </div>
                        {p.fileSize && (
                          <span className="block text-[10px] text-slate-500">{p.fileSize}</span>
                        )}
                      </div>
                    ) : (
                      <span className="text-[11px] italic text-slate-400">Sin archivo</span>
                    )}
                  </td>
                  <td className="px-4 py-4 text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      {hasFile && (
                        <button
                          type="button"
                          disabled={downloadingPolicyId === p.id}
                          onClick={() => handleDownloadPolicyFile(p)}
                          title="Descargar archivo de póliza"
                          className="p-1.5 text-slate-500 hover:text-[#004ac6] hover:bg-[#eff4ff] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={uploadingPolicyId === p.id}
                        onClick={() => handleTriggerAttachFile(p)}
                        title={hasFile ? "Reemplazar archivo de póliza" : "Adjuntar archivo de póliza"}
                        className="p-1.5 text-slate-500 hover:text-[#004ac6] hover:bg-[#eff4ff] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Upload className={`w-3.5 h-3.5 ${uploadingPolicyId === p.id ? "animate-pulse text-[#004ac6]" : ""}`} />
                      </button>
                      {onEditPolicy && (
                        <ActionIconButton
                          action="edit"
                          type="button"
                          onClick={() => onEditPolicy(p)}
                          title="Editar póliza y recordatorio"
                        />
                      )}
                      <ActionIconButton action="delete" type="button" onClick={() =>
                          showConfirm(
                            "¿Eliminar Póliza?",
                            `¿Deseas eliminar la póliza ${p.policyNumber}? Esta acción no se puede deshacer.`,
                            async () => {
                              try {
                                await deletePolicy(p.id);
                                showSuccess("Póliza Eliminada", `La póliza ${p.policyNumber} fue eliminada.`);
                              } catch {
                                showError("Error", "No se pudo eliminar la póliza.");
                              }
                            },
                            "Eliminar"
                          )
                        } title="Eliminar póliza" />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
