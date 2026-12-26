"use client";

import { createSearchMatcher } from "@/lib/search";
import { clientSearchFields } from "@/lib/client-search";

import React, { useState, useMemo, useRef, useEffect } from "react";
import { canManageTicketDepartments, canRoleAction } from "@/lib/permissions";
import { TicketDepartmentsModal } from "./TicketDepartmentsModal";
import { useApp } from "@/lib/state";
import { useToast } from "@/lib/toast-context";
import { X, Headphones, Building2, Wifi, ShieldAlert, UserCheck, Search, ChevronDown, Check, Settings2 } from "lucide-react";
import { TicketDepartment, TicketPriority } from "@/types";
import { TicketSubjectsModal } from "./TicketSubjectsModal";

interface TicketModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialClientId?: string;
}

const CUSTOM_TOPIC = "__custom__";

export function TicketModal({ isOpen, onClose, initialClientId }: TicketModalProps) {
  const { addTicket, clients, clientServices, ticketAssignees, staffDirectory, ticketSubjects, ticketDepartments, currentUser } = useApp();
  const { showError, showSuccess } = useToast();
  const savingTicket = useRef(false);
  const [isSavingTicket, setIsSavingTicket] = useState(false);

  const assignableUsers = useMemo(() => {
    const source = ticketAssignees.length > 0 ? ticketAssignees : staffDirectory;
    const map = new Map<string, { uid: string; displayName: string; role: string }>();
    for (const u of source) {
      if (!u?.displayName) continue;
      if (!map.has(u.displayName)) {
        map.set(u.displayName, { uid: u.uid, displayName: u.displayName, role: String(u.role || "") });
      }
    }
    if (currentUser?.displayName && !map.has(currentUser.displayName)) {
      map.set(currentUser.displayName, {
        uid: currentUser.uid,
        displayName: currentUser.displayName,
        role: String(currentUser.accessRoleName || currentUser.role || ""),
      });
    }
    return [...map.values()];
  }, [ticketAssignees, staffDirectory, currentUser]);

  const defaultAssigneeName = useMemo(
    () =>
      assignableUsers.find((u) => u.role === "tecnico" || u.role === "soporte" || u.role === "admin")?.displayName ||
      assignableUsers[0]?.displayName ||
      currentUser?.displayName ||
      "",
    [assignableUsers, currentUser]
  );

  const [clientId, setClientId] = useState(() => initialClientId || clients[0]?.id || "");
  const [clientSearch, setClientSearch] = useState("");
  const [isClientSearchOpen, setIsClientSearchOpen] = useState(false);
  const clientDropdownRef = useRef<HTMLDivElement>(null);
  const [departmentManuallySelected, setDepartmentManuallySelected] = useState(false);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        clientDropdownRef.current &&
        !clientDropdownRef.current.contains(event.target as Node)
      ) {
        setIsClientSearchOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsClientSearchOpen(false);
      }
    };
    if (isClientSearchOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isClientSearchOpen]);
  const [selectedTopic, setSelectedTopic] = useState<string>(ticketSubjects[0]?.id || CUSTOM_TOPIC);
  const [departmentsOpen, setDepartmentsOpen] = useState(false);
  const [isSubjectsOpen, setIsSubjectsOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState("");
  const [department, setDepartment] = useState<TicketDepartment>("");
  const [selectedServiceId, setSelectedServiceId] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TicketPriority>("media");
  const [assignedToName, setAssignedToName] = useState(defaultAssigneeName);

  // Reiniciar completamente el formulario cada vez que se abre el modal
  // para poder crear múltiples tickets seguidos del mismo cliente sin arrastrar datos previos.
  useEffect(() => {
    if (!isOpen) return;
    setClientId(initialClientId || clients[0]?.id || "");
    setClientSearch("");
    setIsClientSearchOpen(false);
    setSelectedTopic(ticketSubjects[0]?.id || CUSTOM_TOPIC);
    setCustomTitle("");
    setDepartment("");
    setDepartmentManuallySelected(false);
    setDescription("");
    setPriority("media");
    setAssignedToName(defaultAssigneeName);
  }, [isOpen, initialClientId]);

  // Mantener un asignado válido cuando la lista termina de cargar
  useEffect(() => {
    if (!isOpen) return;
    if (!assignedToName && defaultAssigneeName) {
      setAssignedToName(defaultAssigneeName);
    }
  }, [isOpen, assignedToName, defaultAssigneeName]);

  const selectedClient = useMemo(() => clients.find((c) => c.id === clientId), [clients, clientId]);
  const availableServices = useMemo(
    () => clientServices.filter((s) => s.clientId === clientId && s.status !== "retirado"),
    [clientServices, clientId]
  );

  const filteredClients = useMemo(() => {
    if (!clientSearch.trim()) return clients.slice(0, 8);
    const matches = createSearchMatcher(clientSearch);
    return clients.filter(client => matches(...clientSearchFields(client), client.phone)).slice(0, 10);
  }, [clients, clientSearch]);

  // Mantener el servicio seleccionado válido al cambiar de cliente
  React.useEffect(() => {
    if (availableServices.length === 0) {
      setSelectedServiceId("");
    } else if (!availableServices.some((s) => s.id === selectedServiceId)) {
      setSelectedServiceId(availableServices[0].id);
    }
  }, [availableServices, selectedServiceId]);

  // Mantener el asunto seleccionado válido según los asuntos configurados
  React.useEffect(() => {
    if (selectedTopic !== CUSTOM_TOPIC && !ticketSubjects.some((s) => s.id === selectedTopic)) {
      setSelectedTopic(ticketSubjects[0]?.id || CUSTOM_TOPIC);
    }
  }, [ticketSubjects, selectedTopic]);

  const activeDepartments = ticketDepartments.filter(row => row.active);
  const selectedDepartment = activeDepartments.some(row => row.id === department)
    ? department : activeDepartments.find(row => row.id === ticketSubjects.find(subject => subject.id === selectedTopic)?.defaultDepartment)?.id
      || activeDepartments[0]?.id || "";

  if (!isOpen) return null;

  const currentSubject = ticketSubjects.find((s) => s.id === selectedTopic);
  const isCustomTopic = selectedTopic === CUSTOM_TOPIC || !currentSubject;
  const effectiveTitle = isCustomTopic ? customTitle : currentSubject!.name;

  const handleTopicChange = (topicId: string) => {
    setSelectedTopic(topicId);
    if (!departmentManuallySelected) {
      const found = ticketSubjects.find((s) => s.id === topicId);
      if (found) {
        setDepartment(found.defaultDepartment);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingTicket.current) return;
    try {
      if (!clientId) {
        showError("Cliente No Seleccionado", "Debes vincular el ticket a un cliente registrado.");
        return;
      }

      if (!effectiveTitle || effectiveTitle.trim().length < 5) {
        showError("Asunto Incompleto", "Describe brevemente la falla (mínimo 5 caracteres).");
        return;
      }

      if (!description || description.trim().length < 10) {
        showError("Detalle Insuficiente", "Ingresa un reporte técnico más detallado para la cuadrilla (mínimo 10 caracteres).");
        return;
      }

      if (!selectedDepartment) {
        showError("Departamento requerido", "Configura un departamento activo antes de crear el ticket.");
        return;
      }
      const client = selectedClient;
      const service = availableServices.find((s) => s.id === selectedServiceId);
      const assignedUser = assignableUsers.find((u) => u.displayName === assignedToName);

      savingTicket.current = true;
      setIsSavingTicket(true);
      const created = await addTicket({
        clientId,
        clientName: client?.businessName || "Cliente Desconocido",
        clientEmail: client?.email,
        clientPhone: client?.phone,
        clientAddress: client?.address,
        serviceId: service?.id,
        serviceName: service ? service.planName : undefined,
        nodeName: service?.nodeName,
        department: selectedDepartment,
        title: effectiveTitle,
        description,
        priority,
        status: "abierto",
        assignedToId: assignedUser?.uid,
        assignedToName,
        category: currentSubject?.category || "otro",
      });

      const deptName = activeDepartments.find((d) => d.id === selectedDepartment)?.name;
      showSuccess(
        created?.ticketNumber ? `Ticket ${created.ticketNumber} creado` : "Ticket creado",
        deptName
          ? `La incidencia quedó registrada en el departamento ${deptName}.`
          : "La incidencia quedó registrada en el departamento seleccionado."
      );
      onClose();
    } catch (error) {
      window.dispatchEvent(new CustomEvent("inntel:error", { detail: error instanceof Error ? error.message : "No se pudo guardar." }));
    } finally {
      savingTicket.current = false;
      setIsSavingTicket(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-in fade-in duration-150">
      <div className="w-full max-w-3xl bg-white rounded-xl shadow-2xl border border-[#e2e8f0] overflow-hidden flex flex-col max-h-[calc(100dvh-2rem)] my-auto">
        {/* Header Clean Enterprise */}
        <div className="px-6 py-4 bg-[#004ac6] text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-white/10 flex items-center justify-center text-white shadow-xs">
              <Headphones className="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 className="font-bold text-white text-base leading-tight">Nuevo Ticket de Asistencia</h3>
              <p className="text-xs text-blue-100">Registro de soporte técnico e incidencias de clientes</p>
            </div>
          </div>
          <button type="button" aria-label="Cerrar" disabled={isSavingTicket} onClick={onClose} className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 cursor-pointer transition-colors disabled:opacity-50">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs overflow-y-auto flex-1">
          {/* Cliente & Servicio Contratado */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 bg-[#f8f9ff] p-4 rounded-lg border border-[#e2e8f0]">
            <div className="relative">
              <label className="font-bold text-[#434655] flex items-center gap-1.5 mb-1">
                <Building2 className="w-3.5 h-3.5 text-[#004ac6]" />
                Cliente Afectado *
              </label>
              {initialClientId ? (
                <div className="ui-emphasis w-full bg-slate-100 border border-slate-300 rounded-lg px-3 py-2 font-bold text-slate-800">
                  {selectedClient?.businessName || "Cliente Asignado"}
                </div>
              ) : (
                <div className="relative" ref={clientDropdownRef}>
                  <div className="flex items-center">
                    <input
                      type="text"
                      placeholder="Buscar cliente por nombre o RUC..."
                      value={!isClientSearchOpen && selectedClient ? `${selectedClient.businessName} (${selectedClient.identificationNumber})` : clientSearch}
                      onChange={(e) => {
                        setClientSearch(e.target.value);
                        setIsClientSearchOpen(true);
                      }}
                      onFocus={() => setIsClientSearchOpen(true)}
                      onClick={() => setIsClientSearchOpen(true)}
                      className="w-full bg-white border border-[#e2e8f0] rounded-lg pl-8 pr-8 py-2 font-semibold text-[#0b1c30] focus:border-[#004ac6] focus:outline-none"
                    />
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                    <button
                      type="button"
                      onClick={() => setIsClientSearchOpen(!isClientSearchOpen)}
                      className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {isClientSearchOpen && (
                    <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-[#e2e8f0] rounded-lg shadow-lg max-h-52 overflow-y-auto">
                      {filteredClients.length > 0 ? (
                        filteredClients.map((c) => (
                          <div
                            key={c.id}
                            onClick={() => {
                              setClientId(c.id);
                              setClientSearch("");
                              setIsClientSearchOpen(false);
                            }}
                            className={`px-3 py-2 cursor-pointer hover:bg-[#f8f9ff] flex items-center justify-between border-b border-slate-100 last:border-b-0 ${
                              c.id === clientId ? "bg-blue-50/60 font-bold" : ""
                            }`}
                          >
                            <div>
                              <div className="ui-emphasis text-slate-800 font-medium">{c.businessName}</div>
                              <div className="text-[10px] text-slate-500 font-mono">
                                {c.identificationNumber} • {c.phone || "Sin teléfono"}
                              </div>
                            </div>
                            {c.id === clientId && <Check className="w-3.5 h-3.5 text-[#004ac6]" />}
                          </div>
                        ))
                      ) : (
                        <div className="p-3 text-center text-slate-400 text-xs italic">
                          No se encontraron clientes coincidentes
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              {selectedClient && (
                <div className="mt-1 text-[11px] text-slate-500 flex gap-2">
                  <span>Tel: {selectedClient.phone || "S/N"}</span>
                  <span>•</span>
                  <span>Email: {selectedClient.email || "S/N"}</span>
                </div>
              )}
            </div>

            <div>
              <label className="font-bold text-[#434655] flex items-center gap-1.5 mb-1">
                <Wifi className="w-3.5 h-3.5 text-[#004ac6]" />
                Servicio / Plan Afectado
              </label>
              <select
                value={selectedServiceId}
                onChange={(e) => setSelectedServiceId(e.target.value)}
                className="w-full bg-white border border-[#e2e8f0] rounded-lg px-3 py-2 font-semibold text-[#0b1c30] focus:border-[#004ac6] focus:outline-none"
              >
                {availableServices.length > 0 ? (
                  availableServices.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.planName}
                    </option>
                  ))
                ) : (
                  <option value="">(Sin servicios activos registrados)</option>
                )}
              </select>
            </div>
          </div>

          {/* Departamento WHMCS & Prioridad SLA */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-x-1 mb-1">
                <label htmlFor="ticket-destination" className="font-bold text-[#434655]">Departamento destino *</label>
                {canManageTicketDepartments(currentUser) && <button type="button" onClick={() => setDepartmentsOpen(true)}
                  className="text-[11px] font-semibold text-[#004ac6]">Administrar</button>}
              </div>
              <select id="ticket-destination" required
                value={selectedDepartment}
                onChange={(e) => {
                  setDepartment(e.target.value as TicketDepartment);
                  setDepartmentManuallySelected(true);
                }}
                className="w-full bg-white border border-[#e2e8f0] rounded-lg px-3 py-2 font-semibold text-[#0b1c30] focus:border-[#004ac6] focus:outline-none"
              >
                {!activeDepartments.length && <option value="">Sin departamentos activos</option>}
                {activeDepartments.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
            </div>

            <div>
              <label className="font-bold text-[#434655] flex items-center gap-1 mb-1">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                Prioridad / SLA
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as any)}
                className="w-full bg-white border border-[#e2e8f0] rounded-lg px-3 py-2 font-bold text-[#0b1c30] focus:border-[#004ac6] focus:outline-none"
              >
                <option value="baja">Baja (Respuesta 48h)</option>
                <option value="media">Media (Respuesta 24h)</option>
                <option value="alta">Alta (Respuesta 8h)</option>
                <option value="critica">Crítica (SLA Inmediato / Cuadrilla)</option>
              </select>
            </div>

            <div>
              <label className="font-bold text-[#434655] flex items-center gap-1 mb-1">
                <UserCheck className="w-3.5 h-3.5 text-[#004ac6]" />
                Asignado a *
              </label>
              <select
                value={assignedToName}
                onChange={(e) => setAssignedToName(e.target.value)}
                className="w-full bg-white border border-[#e2e8f0] rounded-lg px-3 py-2 font-semibold text-[#0b1c30] focus:border-[#004ac6] focus:outline-none"
              >
                {assignableUsers.map((u) => (
                  <option key={u.uid} value={u.displayName}>
                    {u.displayName}{u.role ? ` (${u.role.toUpperCase()})` : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Motivo / Asunto (configurable) */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="font-bold text-[#434655] block">Motivo / Asunto *</label>
              <button
                type="button"
                onClick={() => setIsSubjectsOpen(true)}
                disabled={!canRoleAction(currentUser,"tickets","canManageSubjects")}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-[#004ac6] hover:underline cursor-pointer"
              >
                <Settings2 className="w-3 h-3" />
                <span>Administrar asuntos</span>
              </button>
            </div>
            <select
              value={isCustomTopic ? CUSTOM_TOPIC : selectedTopic}
              onChange={(e) => handleTopicChange(e.target.value)}
              className="w-full bg-white border border-[#e2e8f0] rounded-lg px-3 py-2 font-semibold text-[#0b1c30] focus:border-[#004ac6] focus:outline-none"
            >
              {ticketSubjects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
              <option value={CUSTOM_TOPIC}>Otro motivo (escribir manualmente)</option>
            </select>

            {isCustomTopic && (
              <input
                type="text"
                required
                placeholder="Escribe el motivo del ticket..."
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                className="w-full mt-2 bg-white border border-[#e2e8f0] rounded-lg px-3 py-2 font-semibold text-[#0b1c30] focus:border-[#004ac6] focus:outline-none"
              />
            )}
          </div>

          {/* Detalle del Problema */}
          <div>
            <label className="font-bold text-[#434655] block mb-1">Descripción / Mensaje Inicial *</label>
            <textarea
              rows={4}
              required
              placeholder="Detalla la situación reportada por el cliente o detectada por monitoreo (niveles de señal, atenuación en dBm, alarma de corte, etc.)..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full bg-white border border-[#e2e8f0] rounded-lg px-3 py-2 text-[#0b1c30] focus:border-[#004ac6] focus:outline-none resize-none"
            />
          </div>

          {/* Footer Actions */}
          <div className="pt-3 flex justify-end gap-2 border-t border-[#e2e8f0]">
            <button
              type="button"
              onClick={onClose}
              disabled={isSavingTicket}
              className="px-4 py-2 text-[#737686] hover:bg-[#f8f9ff] rounded-lg font-bold cursor-pointer transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSavingTicket}
              className="px-4 py-2 bg-[#004ac6] hover:bg-[#2563eb] text-white rounded-lg font-bold shadow-xs cursor-pointer transition-colors disabled:opacity-50"
            >
              {isSavingTicket ? "Guardando…" : "Generar Ticket"}
            </button>
          </div>
        </form>
      </div>
      {departmentsOpen && <TicketDepartmentsModal onClose={() => setDepartmentsOpen(false)} />}
        <TicketSubjectsModal isOpen={isSubjectsOpen} onClose={() => setIsSubjectsOpen(false)} />
    </div>
  );
}
