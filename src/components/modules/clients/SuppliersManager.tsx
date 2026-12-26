"use client";
import { ActionIconButton } from "@/components/ui/ActionIconButton";

import React, { useMemo, useState } from "react";
import { useApp } from "@/lib/state";
import { useToast } from "@/lib/toast-context";
import {
  Building2,
  Plus,
  Search,
  Phone,
  Mail,
  MapPin,
  X,
  Clock,
  Sparkles,
  Loader2,
  Truck,
  Settings2,
} from "lucide-react";
import { Supplier, SupplierCategory } from "@/types";
import {
  canManageSupplierCategories,
  supplierCategoriesWithDefaults,
  supplierCategoryLabel,
  type SupplierCategoryRecord,
} from "@/lib/supplier-categories";
import {
  consultarRucSri,
  limpiarIdentificacion,
  limpiarTextoSri,
  limpiarEmailSri,
} from "@/lib/sri-service";
import { Badge } from "@/components/ui/Badge";
import { DocumentTablePagination, useDocumentPagination } from "@/components/ui/DocumentTablePagination";

export function SuppliersManager() {
  const { currentUser, suppliers, supplierCategories, addSupplier, updateSupplier, deleteSupplier, saveRecord } = useApp();
  const { showSuccess, showError, showWarning, showConfirm } = useToast();

  const canManageCategories = canManageSupplierCategories(currentUser);
  const categories = useMemo(() => supplierCategoriesWithDefaults(supplierCategories), [supplierCategories]);
  const activeCategories = useMemo(() => categories.filter((c) => c.active), [categories]);
  const filterCategoryOptions = useMemo(() => {
    const map = new Map<string, string>(categories.map((c) => [c.id, c.name]));
    for (const s of suppliers) {
      if (s.category && !map.has(s.category)) {
        map.set(s.category, supplierCategoryLabel(s.category, categories));
      }
    }
    return [...map.entries()];
  }, [categories, suppliers]);

  const [searchQuery, setSearchQuery] = useState("");
  const [filterCategory, setFilterCategory] = useState("todas");

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [isLookingUpSri, setIsLookingUpSri] = useState(false);

  const [isCategoriesModalOpen, setIsCategoriesModalOpen] = useState(false);
  const [categoryDraft, setCategoryDraft] = useState<SupplierCategoryRecord | null>(null);
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [categoryError, setCategoryError] = useState("");

  // Form State
  const [ruc, setRuc] = useState("");
  const [razonSocial, setRazonSocial] = useState("");
  const [nombreComercial, setNombreComercial] = useState("");
  const [category, setCategory] = useState<SupplierCategory>("general");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("Quito");
  const [creditDaysDefault, setCreditDaysDefault] = useState<number>(30);
  const [bankName, setBankName] = useState("Banco Pichincha");
  const [bankAccountType, setBankAccountType] = useState<"corriente" | "ahorros">("corriente");
  const [bankAccountNumber, setBankAccountNumber] = useState("");
  const [bankAccountOwner, setBankAccountOwner] = useState("");
  const [notes, setNotes] = useState("");

  const handleLookupSupplierSri = async () => {
    const clean = limpiarIdentificacion(ruc);
    setRuc(clean);
    if (clean.length < 10) {
      showWarning("RUC/CI incompleto", "Ingresa al menos 10 dígitos para consultar en el SRI.");
      return;
    }
    setIsLookingUpSri(true);
    try {
      const d = await consultarRucSri(clean);
      const cleanDoc = limpiarIdentificacion(d.ruc || clean);
      setRuc(cleanDoc);
      setRazonSocial(limpiarTextoSri(d.razonSocial || d.name).toUpperCase());
      setNombreComercial(limpiarTextoSri(d.nombreComercial || d.razonSocial || d.name).toUpperCase());
      if (d.direccion) setAddress(limpiarTextoSri(d.direccion));
      if (d.ciudad) setCity(limpiarTextoSri(d.ciudad));
      if (!bankAccountOwner.trim()) {
        setBankAccountOwner(limpiarTextoSri(d.razonSocial || d.name).toUpperCase());
      }
      showSuccess("Datos Extraídos del SRI", `${d.razonSocial || d.name}`);
    } catch (err: any) {
      showError("Error de Consulta SRI", err?.message || "No se pudo consultar el catastro SRI.");
    } finally {
      setIsLookingUpSri(false);
    }
  };

  const handleOpenModal = (supplier?: Supplier) => {
    if (supplier) {
      setEditingSupplier(supplier);
      setRuc(limpiarIdentificacion(supplier.ruc));
      setRazonSocial(supplier.razonSocial);
      setNombreComercial(supplier.nombreComercial || "");
      setCategory(supplier.category);
      setEmail(limpiarEmailSri(supplier.email));
      setPhone(supplier.phone);
      setAddress(supplier.address);
      setCity(supplier.city || "Quito");
      setCreditDaysDefault(supplier.creditDaysDefault || 0);
      setBankName(supplier.bankName || "Banco Pichincha");
      setBankAccountType(supplier.bankAccountType || "corriente");
      setBankAccountNumber(supplier.bankAccountNumber || "");
      setBankAccountOwner(supplier.bankAccountOwner || "");
      setNotes(supplier.notes || "");
    } else {
      setEditingSupplier(null);
      setRuc("");
      setRazonSocial("");
      setNombreComercial("");
      setCategory(activeCategories[0]?.id || "general");
      setEmail("");
      setPhone("");
      setAddress("");
      setCity("Quito");
      setCreditDaysDefault(30);
      setBankName("Banco Pichincha");
      setBankAccountType("corriente");
      setBankAccountNumber("");
      setBankAccountOwner("");
      setNotes("");
    }
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const cleanRuc = limpiarIdentificacion(ruc);
    const cleanEmail = limpiarEmailSri(email);
    const cleanRazon = limpiarTextoSri(razonSocial).toUpperCase();

    if (!cleanRuc || cleanRuc.length < 10) {
      showError("RUC Inválido", "Ingresa un número de RUC de 13 dígitos o cédula válida.");
      return;
    }
    if (!cleanRazon) {
      showError("Razón Social Requerida", "Ingresa la razón social del proveedor.");
      return;
    }

    try {
      if (editingSupplier) {
        await updateSupplier(editingSupplier.id, {
          ruc: cleanRuc,
          razonSocial: cleanRazon,
          nombreComercial: limpiarTextoSri(nombreComercial).toUpperCase() || undefined,
          category,
          email: cleanEmail,
          phone: phone.trim(),
          address: limpiarTextoSri(address),
          city: limpiarTextoSri(city),
          creditDaysDefault: Number(creditDaysDefault) || 0,
          bankName: bankName.trim() || undefined,
          bankAccountType,
          bankAccountNumber: bankAccountNumber.replace(/\s+/g, "").trim() || undefined,
          bankAccountOwner: limpiarTextoSri(bankAccountOwner) || undefined,
          notes: notes.trim() || undefined,
        });
        showSuccess("Proveedor Actualizado", `Datos de ${cleanRazon} modificados con éxito.`);
      } else {
        await addSupplier({
          ruc: cleanRuc,
          razonSocial: cleanRazon,
          nombreComercial: limpiarTextoSri(nombreComercial).toUpperCase() || undefined,
          category,
          email: cleanEmail,
          phone: phone.trim(),
          address: limpiarTextoSri(address),
          city: limpiarTextoSri(city),
          creditDaysDefault: Number(creditDaysDefault) || 0,
          bankName: bankName.trim() || undefined,
          bankAccountType,
          bankAccountNumber: bankAccountNumber.replace(/\s+/g, "").trim() || undefined,
          bankAccountOwner: limpiarTextoSri(bankAccountOwner) || undefined,
          notes: notes.trim() || undefined,
          status: "activo",
        });
        showSuccess("Proveedor Creado", `Proveedor ${cleanRazon} incorporado al directorio.`);
      }

      setIsModalOpen(false);
    } catch (err: any) {
      showError("Error al Guardar", err?.message || "No se pudo guardar el proveedor.");
    }
  };

  const handleDelete = (s: Supplier) => {
    showConfirm(
      "Eliminar Proveedor",
      `¿Estás seguro de eliminar a ${s.razonSocial}? No afectará las compras ya emitidas.`,
      async () => {
        try {
          await deleteSupplier(s.id);
          showSuccess("Eliminado", `Proveedor ${s.razonSocial} eliminado.`);
        } catch (err: any) {
          showError("Error al Eliminar", err?.message || "No se pudo eliminar.");
        }
      }
    );
  };

  const handleSaveCategory = async (item: SupplierCategoryRecord) => {
    const name = item.name.trim();
    if (name.length < 2) {
      setCategoryError("Escribe un nombre de al menos dos caracteres.");
      return;
    }
    setCategoryBusy(true);
    setCategoryError("");
    try {
      await saveRecord("supplierCategories", { name, active: item.active }, item.id || crypto.randomUUID());
      setCategoryDraft(null);
      showSuccess("Categoría actualizada", name);
    } catch (err: any) {
      setCategoryError(err?.message || "No se pudo guardar la categoría.");
    } finally {
      setCategoryBusy(false);
    }
  };

  const filteredSuppliers = suppliers.filter((s) => {
    const q = searchQuery.toLowerCase().trim();
    const qNoSpaces = q.replace(/\s+/g, "");
    const matchSearch =
      !q ||
      s.razonSocial.toLowerCase().includes(q) ||
      (s.nombreComercial && s.nombreComercial.toLowerCase().includes(q)) ||
      limpiarIdentificacion(s.ruc).toLowerCase().includes(qNoSpaces) ||
      s.city?.toLowerCase().includes(q);

    const matchCat = filterCategory === "todas" || s.category === filterCategory;

    return matchSearch && matchCat;
  });

  const suppliersPage = useDocumentPagination(filteredSuppliers, [searchQuery, filterCategory]);

  return (
    <div className="space-y-6">
      {/* Unified Toolbar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-3 bg-white rounded-xl border border-[#e2e8f0] shadow-2xs">
        <div className="relative w-full sm:w-96">
          <Search className="w-4 h-4 text-[#737686] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Buscar por RUC, razón social o ciudad..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-[#f8f9ff] border border-[#e2e8f0] rounded-lg text-xs text-[#0b1c30] placeholder-[#737686] focus:outline-hidden focus:border-[#004ac6] transition-colors"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto flex-wrap">
          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="px-3 py-2 bg-[#f8f9ff] border border-[#e2e8f0] rounded-lg text-xs font-medium text-[#434655] focus:outline-hidden focus:border-[#004ac6]"
          >
            <option value="todas">Todas las categorías</option>
            {filterCategoryOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>

          {canManageCategories && (
            <button
              type="button"
              onClick={() => {
                setCategoryDraft(null);
                setCategoryError("");
                setIsCategoriesModalOpen(true);
              }}
              className="flex items-center justify-center gap-1.5 px-3 py-2 bg-white hover:bg-[#f8f9ff] text-[#434655] border border-[#cbd5e1] rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap"
            >
              <Settings2 className="w-3.5 h-3.5 text-[#004ac6]" />
              <span>Categorías</span>
            </button>
          )}

          <button
            onClick={() => handleOpenModal()}
            className="flex items-center justify-center gap-1.5 px-4 py-2 bg-[#004ac6] hover:bg-[#003da6] text-white rounded-lg text-xs font-bold transition-all shadow-xs cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Nuevo Proveedor</span>
          </button>
        </div>
      </div>

      {/* Table of Suppliers */}
      <div className="bg-white rounded-xl border border-[#e2e8f0] shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="table-fixed w-full text-left text-xs border-collapse">
            <caption className="sr-only">Directorio de Proveedores</caption>
            <thead className="bg-[#f8f9ff] text-[#004ac6] font-bold text-xs uppercase tracking-wider border-b border-[#e2e8f0]">
              <tr>
                <th scope="col" className="py-3.5 px-4 w-[28%]">Proveedor</th>
                <th scope="col" className="py-3.5 px-4 w-[14%]">Categoría</th>
                <th scope="col" className="py-3.5 px-4 w-[22%]">Contacto</th>
                <th scope="col" className="py-3.5 px-4 w-[14%] text-center">Crédito</th>
                <th scope="col" className="py-3.5 px-4 w-[14%]">Banco</th>
                <th scope="col" className="py-3.5 px-4 w-[8%] text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f1f5f9] text-[#0b1c30]">
              {filteredSuppliers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-xs text-[#737686]">
                    <Building2 className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="font-bold text-slate-600">No se encontraron proveedores que coincidan.</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">Usa el botón &quot;+ Añadir Proveedor&quot; para registrar un nuevo proveedor.</p>
                  </td>
                </tr>
              ) : (
                suppliersPage.rows.map((supplier) => (
                  <tr key={supplier.id} className="hover:bg-[#f8f9ff] transition-colors">
                    <td className="py-4 px-5">
                      <div className="ui-emphasis font-bold text-[#0b1c30] text-sm">{supplier.razonSocial}</div>
                      {supplier.nombreComercial && (
                        <div className="text-[11px] text-[#737686]">{supplier.nombreComercial}</div>
                      )}
                      <div className="text-[10px] font-mono text-[#004ac6] font-semibold mt-0.5">
                        RUC: {supplier.ruc}
                      </div>
                    </td>
                    <td className="py-4 px-4">
                      <Badge className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold bg-[#eff4ff] text-[#004ac6] border border-[#bfdbfe]">
                        {supplierCategoryLabel(supplier.category, categories)}
                      </Badge>
                    </td>
                    <td className="py-4 px-4">
                      <div className="space-y-1 text-xs">
                        {supplier.email && (
                          <div className="flex items-center gap-1.5 text-[#434655]">
                            <Mail className="w-3.5 h-3.5 text-[#737686] shrink-0" />
                            <span className="truncate max-w-[200px]" title={supplier.email}>{supplier.email}</span>
                          </div>
                        )}
                        {supplier.phone && (
                          <div className="flex items-center gap-1.5 text-[#737686]">
                            <Phone className="w-3.5 h-3.5 shrink-0" />
                            <span>{supplier.phone}</span>
                          </div>
                        )}
                        {(supplier.city || supplier.address) && (
                          <div className="text-[11px] text-[#737686] flex items-center gap-1 truncate max-w-[220px]" title={supplier.address || supplier.city}>
                            <MapPin className="w-3 h-3 shrink-0 text-[#737686]" />
                            <span className="truncate">{supplier.city ? `${supplier.city} - ` : ""}{supplier.address || ""}</span>
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="py-4 px-4 text-center">
                      <Badge className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-slate-100 text-[#434655] border border-slate-200">
                        <Clock className="w-3 h-3 text-[#004ac6]" />
                        <span>
                          {supplier.creditDaysDefault > 0
                            ? `${supplier.creditDaysDefault} días crédito`
                            : "Contado inmediato"}
                        </span>
                      </Badge>
                    </td>
                    <td className="py-4 px-5">
                      {supplier.bankAccountNumber ? (
                        <div>
                          <div className="font-bold text-[#0b1c30] text-xs">{supplier.bankName || "Banco"}</div>
                          <div className="font-mono text-[11px] text-[#004ac6] font-semibold bg-blue-50 px-2 py-0.5 rounded border border-blue-100 inline-block mt-0.5">
                            {supplier.bankAccountNumber}
                          </div>
                          {supplier.bankAccountType && (
                            <div className="text-[10px] text-[#737686] capitalize mt-0.5">
                              Cuenta {supplier.bankAccountType}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400 italic">Sin cuenta registrada</span>
                      )}
                    </td>
                    <td className="py-4 px-5 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <ActionIconButton action="edit" onClick={() => handleOpenModal(supplier)} title="Editar proveedor" />
                        <ActionIconButton action="delete" onClick={() => handleDelete(supplier)} title="Eliminar proveedor" />
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <DocumentTablePagination {...suppliersPage.controls} />

        {/* Institutional Table Footer */}
        <div className="p-3 px-5 border-t border-[#e2e8f0] bg-[#f8f9ff] flex items-center justify-between text-xs text-[#737686]">
          <span>
            Total proveedores: <strong className="text-[#0b1c30]">{suppliers.length}</strong>
            {filteredSuppliers.length !== suppliers.length && (
              <span className="ml-1 text-[#004ac6]">({filteredSuppliers.length} mostrados)</span>
            )}
          </span>
        </div>
      </div>

      {/* Modal Crear / Editar Proveedor */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl shadow-2xl border border-[#e2e8f0] w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in duration-150">
            <div className="px-6 py-4 bg-[#004ac6] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-white/10 text-white flex items-center justify-center shadow-xs">
                  <Truck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="ui-emphasis text-base font-bold text-white">
                    {editingSupplier ? `Editar Proveedor: ${editingSupplier.razonSocial || editingSupplier.nombreComercial || "Proveedor"}` : "Nuevo Proveedor"}
                  </h3>
                  <p className="text-xs text-white/80">
                    Información fiscal, contactos y datos bancarios para pagos
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto flex-1 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">
                    RUC / Identificación Fiscal (Sin espacios) *
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      placeholder="1792189421001"
                      value={ruc}
                      onChange={(e) => setRuc(e.target.value.replace(/\s+/g, ""))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleLookupSupplierSri();
                        }
                      }}
                      required
                      className="flex-1 px-3 py-2 bg-white border border-[#cbd5e1] rounded-lg font-mono font-medium text-[#0b1c30]"
                    />
                    <button
                      type="button"
                      onClick={handleLookupSupplierSri}
                      disabled={isLookingUpSri}
                      className="px-3 py-2 bg-[#004ac6] hover:bg-[#003da6] text-white rounded-lg font-bold text-xs flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {isLookingUpSri ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>SRI</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">
                    Categoría de Proveedor *
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-[#cbd5e1] rounded-lg text-xs"
                  >
                    {category && !activeCategories.some((item) => item.id === category) && (
                      <option value={category}>
                        {supplierCategoryLabel(category, categories)} (inactiva)
                      </option>
                    )}
                    {activeCategories.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">
                    Razón Social *
                  </label>
                  <input
                    type="text"
                    placeholder="ej. FIBERLUX ECUADOR S.A."
                    value={razonSocial}
                    onChange={(e) => setRazonSocial(e.target.value)}
                    required
                    className="w-full px-3 py-2 bg-white border border-[#cbd5e1] rounded-lg text-[#0b1c30] font-medium uppercase"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">
                    Nombre Comercial
                  </label>
                  <input
                    type="text"
                    placeholder="ej. FIBERLUX"
                    value={nombreComercial}
                    onChange={(e) => setNombreComercial(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-[#cbd5e1] rounded-lg text-[#0b1c30] uppercase"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">Email de Contacto</label>
                  <input
                    type="email"
                    placeholder="ventas@proveedor.ec"
                    value={email}
                    onChange={(e) => setEmail(e.target.value.replace(/\s+/g, ""))}
                    className="w-full px-3 py-2 bg-white border border-[#cbd5e1] rounded-lg"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">Teléfono</label>
                  <input
                    type="text"
                    placeholder="+593 2 394 5000"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-[#cbd5e1] rounded-lg"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">Ciudad</label>
                  <input
                    type="text"
                    placeholder="Quito, Guayaquil, etc."
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-[#cbd5e1] rounded-lg"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">Dirección Matriz</label>
                <input
                  type="text"
                  placeholder="Av. Principal N° 123 y Secundaria"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-[#cbd5e1] rounded-lg"
                />
              </div>

              {/* Commercial and Banking */}
              <div className="p-4 bg-[#f8f9ff] rounded-xl border border-[#e2e8f0] space-y-3">
                <div className="text-[11px] font-bold text-[#004ac6] uppercase tracking-wider">
                  Condiciones Comerciales & Cuentas para Pago
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-[#737686]">Días de Crédito Habituales (0 = Contado)</label>
                    <input
                      type="number"
                      min="0"
                      value={creditDaysDefault}
                      onChange={(e) => setCreditDaysDefault(parseInt(e.target.value) || 0)}
                      className="w-full px-2 py-1.5 bg-white border border-[#cbd5e1] rounded font-mono font-bold"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-[#737686]">Banco</label>
                    <input
                      type="text"
                      placeholder="Banco Pichincha, Guayaquil..."
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-[#cbd5e1] rounded"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-[#737686]">Tipo y N° de Cuenta Bancaria</label>
                    <div className="flex gap-2">
                      <select
                        value={bankAccountType}
                        onChange={(e) => setBankAccountType(e.target.value as any)}
                        className="w-1/3 px-2 py-1.5 bg-white border border-[#cbd5e1] rounded text-[11px]"
                      >
                        <option value="corriente">Cta. Cte</option>
                        <option value="ahorros">Ahorros</option>
                      </select>
                      <input
                        type="text"
                        placeholder="N° de Cuenta"
                        value={bankAccountNumber}
                        onChange={(e) => setBankAccountNumber(e.target.value)}
                        className="w-2/3 px-2 py-1.5 bg-white border border-[#cbd5e1] rounded font-mono"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-[#737686]">Titular de la Cuenta</label>
                    <input
                      type="text"
                      placeholder="Nombre del beneficiario"
                      value={bankAccountOwner}
                      onChange={(e) => setBankAccountOwner(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-[#cbd5e1] rounded"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">Notas Internas</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Detalles sobre acuerdos comerciales, ejecutivos de cuenta, etc."
                  className="w-full p-2 bg-white border border-[#cbd5e1] rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-[#e2e8f0]">
                <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 font-semibold text-[#434655]">
                  Cancelar
                </button>
                <button type="submit" className="px-5 py-2.5 bg-[#004ac6] hover:bg-[#003da6] text-white rounded-xl font-bold shadow-xs cursor-pointer">
                  {editingSupplier ? "Guardar Cambios" : "Crear Proveedor"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Administrar Categorías de Proveedores */}
      {isCategoriesModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="supplier-categories-title"
            className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#004ac6] px-5 py-3.5 text-white">
              <div>
                <h2 id="supplier-categories-title" className="text-sm font-bold text-white">
                  Categorías de proveedores
                </h2>
                <p className="text-[11px] text-blue-100">
                  Crea, renombra o desactiva categorías según tu operación
                </p>
              </div>
              <button
                type="button"
                aria-label="Cerrar"
                disabled={categoryBusy}
                onClick={() => setIsCategoriesModalOpen(false)}
                className="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 p-5 text-xs">
              <p className="text-slate-600">
                Las categorías inactivas salen del formulario de nuevos proveedores, pero conservan el historial de los ya registrados.
              </p>
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {categories.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                    <span className="font-semibold text-[#0b1c30]">
                      {item.name}
                      {!item.active && <span className="ml-2 font-normal text-slate-400">Inactiva</span>}
                    </span>
                    <div className="flex items-center gap-2">
                      <ActionIconButton
                        action="edit"
                        label="Renombrar"
                        type="button"
                        disabled={categoryBusy}
                        onClick={() => {
                          setCategoryError("");
                          setCategoryDraft(item);
                        }}
                      />
                      <button
                        type="button"
                        disabled={categoryBusy}
                        onClick={() => {
                          void handleSaveCategory({ ...item, active: !item.active });
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        {item.active ? "Desactivar" : "Activar"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              {categoryDraft ? (
                <form
                  className="flex items-end gap-2 pt-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleSaveCategory(categoryDraft);
                  }}
                >
                  <label className="flex-1 font-semibold text-[#434655]">
                    Nombre de la categoría
                    <input
                      required
                      minLength={2}
                      maxLength={80}
                      placeholder="Ej: Consultoría Legal, Servicios Básicos..."
                      value={categoryDraft.name}
                      onChange={(event) => setCategoryDraft({ ...categoryDraft, name: event.target.value })}
                      className="mt-1 w-full rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-xs text-[#0b1c30] focus:border-[#004ac6] focus:outline-hidden"
                      autoFocus
                    />
                  </label>
                  <button
                    type="button"
                    disabled={categoryBusy}
                    onClick={() => setCategoryDraft(null)}
                    className="px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-600 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={categoryBusy}
                    className="px-4 py-2 rounded-lg bg-[#004ac6] hover:bg-[#003da6] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                  >
                    {categoryBusy ? "Guardando..." : "Guardar"}
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  disabled={categoryBusy}
                  onClick={() => {
                    setCategoryError("");
                    setCategoryDraft({ id: "", name: "", active: true });
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#004ac6] hover:bg-[#003da6] text-white text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nueva categoría</span>
                </button>
              )}
              {categoryError && (
                <p role="alert" className="rounded-lg bg-rose-50 p-2 text-rose-700 font-medium">
                  {categoryError}
                </p>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
