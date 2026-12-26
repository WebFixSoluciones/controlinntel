"use client";

import React, { useEffect, useState } from "react";
import { useApp } from "@/lib/state";
import { useToast } from "@/lib/toast-context";
import { ArcotelPolicy } from "@/types";
import { validateDateRange, validateMonetaryAmount } from "@/lib/validation-engine";
import { getEcuadorDate, diffInCalendarDays } from "@/lib/date-utils";
import { compressImageFile, formatBytes, planUpload } from "@/lib/file-upload";
import { uploadStoredFile } from "@/lib/stored-file-upload";
import { X, ShieldPlus, Check, Upload, FileText } from "lucide-react";

interface PolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
  clientId?: string;
  clientName?: string;
  defaultTitleGrantCode?: string;
  defaultReminderDays?: number;
  policyToEdit?: ArcotelPolicy | null;
}

const POLICY_REMINDER_OPTIONS = [
  { value: 15, label: "15 días antes" },
  { value: 30, label: "30 días antes (Recomendado)" },
  { value: 45, label: "45 días antes" },
  { value: 60, label: "60 días antes" },
  { value: 90, label: "90 días antes" },
];

export function PolicyModal({
  isOpen,
  onClose,
  clientId,
  clientName,
  defaultTitleGrantCode,
  defaultReminderDays = 30,
  policyToEdit = null,
}: PolicyModalProps) {
  const { addPolicy, updatePolicy } = useApp();
  const { showError, showSuccess } = useToast();

  const [policyNumber, setPolicyNumber] = useState("");
  const [insuranceCompany, setInsuranceCompany] = useState("");
  const [policyType, setPolicyType] = useState<ArcotelPolicy["policyType"]>("fiel_cumplimiento");
  const [titleGrantCode, setTitleGrantCode] = useState(defaultTitleGrantCode || "");
  const [startDate, setStartDate] = useState(getEcuadorDate());
  const [expirationDate, setExpirationDate] = useState("");
  const [reminderDays, setReminderDays] = useState<number>(defaultReminderDays || 30);
  const [insuredAmount, setInsuredAmount] = useState<number | "">("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [busyLabel, setBusyLabel] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    if (policyToEdit) {
      setPolicyNumber(policyToEdit.policyNumber || "");
      setInsuranceCompany(policyToEdit.insuranceCompany || "");
      setPolicyType(policyToEdit.policyType || "fiel_cumplimiento");
      setTitleGrantCode(policyToEdit.titleGrantCode || defaultTitleGrantCode || "");
      setStartDate(policyToEdit.startDate || getEcuadorDate());
      setExpirationDate(policyToEdit.expirationDate || "");
      setReminderDays(policyToEdit.reminderDays && policyToEdit.reminderDays > 0 ? policyToEdit.reminderDays : defaultReminderDays || 30);
      setInsuredAmount(policyToEdit.insuredAmount ?? "");
      setSelectedFile(null);
      setBusyLabel("");
      return;
    }
    setPolicyNumber("");
    setInsuranceCompany("");
    setPolicyType("fiel_cumplimiento");
    setTitleGrantCode(defaultTitleGrantCode || "");
    setStartDate(getEcuadorDate());
    setExpirationDate("");
    setReminderDays(defaultReminderDays && defaultReminderDays > 0 ? defaultReminderDays : 30);
    setInsuredAmount("");
    setSelectedFile(null);
    setBusyLabel("");
  }, [isOpen, clientId, defaultTitleGrantCode, defaultReminderDays, policyToEdit]);

  if (!isOpen) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const plan = planUpload(file);
    if (!plan.ok) {
      showError("Archivo no permitido", plan.reason || "Selecciona un PDF, imagen o documento válido (máx. 15 MB).");
      e.target.value = "";
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyLabel) return;

    try {
      if (!policyNumber || policyNumber.trim().length < 4) {
        showError("Número de Póliza Inválido", "Por favor ingresa un número de póliza válido (ej. POL-2026-99482).");
        return;
      }

      if (!insuranceCompany || insuranceCompany.trim().length < 3) {
        showError("Aseguradora Requerida", "Indica la compañía de seguros emisora de la garantía.");
        return;
      }

      const dateVal = validateDateRange(startDate, expirationDate);
      if (!dateVal.isValid) {
        showError("Fechas Inválidas", dateVal.error || "La fecha de vencimiento no es coherente.");
        return;
      }

      const numAmount = Number(insuredAmount) || 0;
      const amountVal = validateMonetaryAmount(numAmount, "Monto asegurado");
      if (!amountVal.isValid) {
        showError("Monto Inválido", amountVal.error || "El monto asegurado debe ser mayor a cero.");
        return;
      }

      let filePayload: Pick<ArcotelPolicy, "pdfUrl" | "fileName" | "fileSize" | "byteSize" | "sha256"> = {};
      if (selectedFile) {
        const plan = planUpload(selectedFile);
        if (!plan.ok) {
          showError("Archivo no permitido", plan.reason || "Verifica el archivo seleccionado.");
          return;
        }
        setBusyLabel("Subiendo archivo...");
        const preparedFile = plan.compress ? await compressImageFile(selectedFile) : selectedFile;
        const stored = await uploadStoredFile(preparedFile, `arcotel/${clientId || "global"}/polizas`);
        if (!stored.url || !stored.size) {
          throw new Error("El archivo no se almacenó correctamente. Intenta nuevamente.");
        }
        filePayload = {
          pdfUrl: stored.url,
          fileName: preparedFile.name,
          fileSize: formatBytes(stored.size),
          byteSize: stored.size,
          sha256: stored.sha256,
        };
      }

      setBusyLabel(policyToEdit ? "Actualizando póliza..." : "Guardando póliza...");
      const normalizedReminder = Number(reminderDays) > 0 ? Number(reminderDays) : 30;
      const days = diffInCalendarDays(getEcuadorDate(), expirationDate);
      const status = days < 0 ? "vencida" : days <= normalizedReminder ? "por_vencer" : "vigente";
      const ownerClientId = policyToEdit?.clientId || clientId;

      if (policyToEdit) {
        await updatePolicy(policyToEdit.id, {
          ...(ownerClientId ? { clientId: ownerClientId } : {}),
          policyNumber: policyNumber.trim(),
          insuranceCompany: insuranceCompany.trim(),
          policyType,
          titleGrantCode: titleGrantCode.trim(),
          startDate,
          expirationDate,
          reminderDays: normalizedReminder,
          insuredAmount: numAmount,
          status,
          daysUntilExpiration: days,
          ...filePayload,
        });
        showSuccess(
          "Póliza Actualizada",
          `Póliza ${policyNumber.trim()} actualizada (alerta ${normalizedReminder} días antes del vencimiento).`
        );
      } else {
        await addPolicy({
          ...(ownerClientId ? { clientId: ownerClientId } : {}),
          policyNumber: policyNumber.trim(),
          insuranceCompany: insuranceCompany.trim(),
          policyType,
          titleGrantCode: titleGrantCode.trim(),
          startDate,
          expirationDate,
          reminderDays: normalizedReminder,
          insuredAmount: numAmount,
          status,
          daysUntilExpiration: days,
          ...filePayload,
        });

        showSuccess(
          "Póliza Registrada",
          clientName
            ? `Póliza ${policyNumber.trim()} guardada exclusivamente para ${clientName}.`
            : `Póliza ${policyNumber.trim()} guardada en el registro regulatorio ARCOTEL.`
        );
      }
      onClose();
    } catch (error) {
      showError("No se pudo guardar", error instanceof Error ? error.message : "No se pudo guardar la póliza.");
    } finally {
      setBusyLabel("");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 animate-in fade-in duration-150">
      <div className="relative w-full max-w-3xl bg-white rounded-xl shadow-2xl border border-[#e2e8f0] overflow-hidden flex flex-col">
        <div className="px-6 py-4 bg-[#004ac6] text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-white/10 text-white flex items-center justify-center shadow-xs">
              <ShieldPlus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-white text-sm">
                {policyToEdit ? "Editar Póliza ARCOTEL" : "Registrar Póliza ARCOTEL"}
              </h3>
              <p className="text-xs text-blue-100">
                {clientName
                  ? `Registro exclusivo para: ${clientName}`
                  : "Garantías y títulos habilitantes de telecomunicaciones"}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={onClose}
            className="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="font-bold text-[#434655] block mb-1">Número de Póliza *</label>
              <input
                type="text"
                required
                placeholder="POL-2026-99482"
                value={policyNumber}
                onChange={(e) => setPolicyNumber(e.target.value)}
                className="w-full bg-slate-50 border border-[#cbd5e1] rounded-lg px-3 py-2 font-mono font-bold text-[#0b1c30] focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden"
              />
            </div>

            <div>
              <label className="font-bold text-[#434655] block mb-1">Código de Título / Concesionario</label>
              <input
                type="text"
                placeholder="Ej. 1222784 o SAI-2026"
                value={titleGrantCode}
                onChange={(e) => setTitleGrantCode(e.target.value)}
                className="w-full bg-slate-50 border border-[#cbd5e1] rounded-lg px-3 py-2 font-mono font-semibold text-[#0b1c30] focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="font-bold text-[#434655] block mb-1">Aseguradora *</label>
              <input
                type="text"
                required
                placeholder="Chubb Seguros / Seguros Alianza / BanEcuador"
                value={insuranceCompany}
                onChange={(e) => setInsuranceCompany(e.target.value)}
                className="w-full bg-slate-50 border border-[#cbd5e1] rounded-lg px-3 py-2 font-semibold text-[#0b1c30] focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden"
              />
            </div>

            <div>
              <label className="font-bold text-[#434655] block mb-1">Tipo de Cobertura</label>
              <select
                value={policyType}
                onChange={(e) => setPolicyType(e.target.value as ArcotelPolicy["policyType"])}
                className="w-full bg-slate-50 border border-[#cbd5e1] rounded-lg px-3 py-2 font-semibold text-[#0b1c30] focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden cursor-pointer"
              >
                <option value="fiel_cumplimiento">Fiel Cumplimiento de Título</option>
                <option value="responsabilidad_civil">Responsabilidad Civil</option>
                <option value="buen_uso_anticipo">Buen Uso de Anticipo</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="font-bold text-[#434655] block mb-1">Monto Asegurado ($ USD) *</label>
              <input
                type="number"
                step="0.01"
                required
                placeholder="25000"
                value={insuredAmount}
                onChange={(e) => setInsuredAmount(e.target.value === "" ? "" : Number(e.target.value))}
                className="w-full bg-slate-50 border border-[#cbd5e1] rounded-lg px-3 py-2 font-bold text-[#004ac6] focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden"
              />
            </div>

            <div>
              <label className="font-bold text-[#434655] block mb-1">Fecha de Inicio *</label>
              <input
                type="date"
                required
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full bg-slate-50 border border-[#cbd5e1] rounded-lg px-3 py-2 font-bold text-[#0b1c30] focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden"
              />
            </div>

            <div>
              <label className="font-bold text-[#434655] block mb-1">Fecha de Expiración *</label>
              <input
                type="date"
                required
                value={expirationDate}
                onChange={(e) => setExpirationDate(e.target.value)}
                className="w-full bg-slate-50 border border-[#cbd5e1] rounded-lg px-3 py-2 font-bold text-[#0b1c30] focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden"
              />
            </div>

            <div>
              <label className="font-bold text-[#434655] block mb-1">Recordatorio de Vencimiento *</label>
              <select
                value={reminderDays}
                onChange={(e) => setReminderDays(Number(e.target.value))}
                className="w-full bg-slate-50 border border-[#cbd5e1] rounded-lg px-3 py-2 font-semibold text-[#0b1c30] focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden cursor-pointer"
              >
                {POLICY_REMINDER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="font-bold text-[#434655] block mb-1">
              Archivo de la Póliza (PDF, imagen o documento — máx. 15 MB)
            </label>
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.doc,.xlsx,.xls"
              onChange={handleFileChange}
              className="w-full bg-slate-50 border border-dashed border-[#cbd5e1] rounded-lg p-3 text-xs text-[#434655] cursor-pointer file:mr-3 file:py-1 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-bold file:bg-[#004ac6] file:text-white hover:file:bg-[#003da6]"
            />
            {selectedFile ? (
              <div className="mt-1.5 flex items-center gap-2 text-[11px] font-semibold text-emerald-700">
                <FileText className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{selectedFile.name}</span>
                <span className="text-slate-500 font-normal">({formatBytes(selectedFile.size)})</span>
              </div>
            ) : policyToEdit?.pdfUrl && policyToEdit.pdfUrl !== "#" ? (
              <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-600">
                <FileText className="w-3.5 h-3.5 shrink-0 text-[#004ac6]" />
                <span className="truncate">Archivo actual: {policyToEdit.fileName || "Póliza adjunta"}</span>
                {policyToEdit.fileSize && <span className="text-slate-400">({policyToEdit.fileSize})</span>}
              </div>
            ) : null}
          </div>

          <div className="pt-3 flex items-center justify-end gap-2 border-t border-[#e2e8f0]">
            <button
              type="button"
              disabled={Boolean(busyLabel)}
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-[#737686] hover:bg-[#f1f5f9] font-bold cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={Boolean(busyLabel)}
              className="px-5 py-2 bg-[#004ac6] hover:bg-[#003da6] disabled:opacity-60 text-white rounded-lg font-bold shadow-xs flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              {busyLabel ? <Upload className="w-4 h-4 animate-pulse" /> : <Check className="w-4 h-4" />}
              <span>{busyLabel || (policyToEdit ? "Guardar Cambios" : "Guardar Póliza")}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
