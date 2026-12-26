import type { UserProfile } from "@/types";
import { canAccessSubmodule, canUser } from "./permissions.ts";

export interface SupplierCategoryRecord {
  id: string;
  name: string;
  active: boolean;
}

export const defaultSupplierCategories: SupplierCategoryRecord[] = [
  { id: "servicios_profesionales", name: "Servicios Profesionales", active: true },
  { id: "tecnologia_software", name: "Tecnología y Software", active: true },
  { id: "suministros_oficina", name: "Suministros y Oficina", active: true },
  { id: "fibra_optica", name: "Fibra Óptica y Pasivos", active: true },
  { id: "equipos_networking", name: "Equipos Networking", active: true },
  { id: "transito_ip", name: "Tránsito IP", active: true },
  { id: "ferreteria_infraestructura", name: "Ferretería e Infraestructura", active: true },
  { id: "arriendo_espacio_nodo", name: "Arriendo / Infraestructura", active: true },
  { id: "general", name: "General / Varios", active: true },
];

export function supplierCategoriesWithDefaults(records: SupplierCategoryRecord[] = []): SupplierCategoryRecord[] {
  return [...new Map([...defaultSupplierCategories, ...records].map((category) => [category.id, category])).values()];
}

export function canManageSupplierCategories(user: UserProfile): boolean {
  if (user.status !== "activo" || user.role === "consulta") return false;
  if (user.role === "superadmin") return true;
  return canAccessSubmodule(user, "personas", "proveedores") && canUser(user, "compras", "canCreateSupplier");
}

export function supplierCategoryKey(name: string): string {
  return name.trim().normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");
}

export function supplierCategoryLabel(id: string | undefined, categories: SupplierCategoryRecord[]): string {
  if (!id) return "General";
  return categories.find((category) => category.id === id)?.name || id.replace(/_/g, " ");
}
