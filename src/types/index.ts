import type { UserModulePermissions } from "./purchases";

export type UserRole =
  | "superadmin"
  | "admin"
  | "ventas"
  | "finanzas"
  | "tecnico"
  | "soporte"
  | "bodega"
  | "legal"
  | "consulta";

export type SystemPermission =
  | "all"
  | "manage_users"
  | "manage_vault"
  | "manage_clients"
  | "manage_network"
  | "manage_tickets"
  | "manage_finance"
  | "manage_policies"
  | "export_reports"
  | "delete_files"
  | "delete_clients"
  | "edit_invoices"
  | "delete_invoices";

export interface UserProfile {
  accessRoleId?: string | null;
  accessRoleName?: string;
  accessRoleVersion?: number;
  accessRoleStatus?: "activo" | "inactivo" | "missing";
  permissionOverrides?: Record<string, boolean>;
  permissionModelVersion?: 2;
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  department?: string;
  phone?: string;
  avatarUrl?: string;
  status?: "activo" | "inactivo";
  permissions?: SystemPermission[];
  modulePermissions?: UserModulePermissions;
}

export interface DocumentTemplate {
  id: string;
  name: string;
  description: string;
  category: "Contratos" | "Técnico / Red" | "Comercial / Ventas" | "Legal / ARCOTEL" | "Finanzas";
  systemTemplateId?: string;
  fileName: string;
  fileSize: string;
  fileType: string;
  fileData?: string;
  uploadedAt: string;
  uploadedBy: string;
  version?: number;
  updatedAt?: string;
  updatedBy?: string;
}

export interface SystemUser extends UserProfile {
  version?: number;
  passwordHash?: string;
  status: "activo" | "inactivo";
  permissions: SystemPermission[];
  createdAt: string;
  lastLogin?: string;
}

export type IdentificationType = "RUC" | "CEDULA" | "PASAPORTE";
export type ServiceBillingType = "prepago" | "pospago" | "postpago";
export type ServicePaymentMethod = "efectivo" | "transferencia" | "tarjeta" | "credito";
export type ServiceBillingFrequency = "mensual" | "trimestral" | "semestral" | "anual";
export type ServiceContractDuration =
  | "mensual"
  | "trimestral"
  | "semestral"
  | "anual"
  | "bianual"
  | "indefinido";
export type ServiceCategory =
  | "internet"
  | "hosting"
  | "dominio"
  | "telefonia"
  | "mantenimiento"
  | "licencia"
  | "otro";
export type ServiceStatus = "activo" | "inactivo" | "por_renovar" | "suspendido" | "retirado" | "en_instalacion";

export interface ClientService {
  version?: number;
  cycleAnchor?: "calendario" | "aniversario";
  firstPeriodPolicy?: "prorrateo" | "completo";
  creditDays?: number;
  zeroPriceReason?: string;
  id: string;
  clientId: string;
  planId: string;
  planName: string;
  downloadMbps: number;
  uploadMbps: number;
  basePrice: number;
  customPrice: number;
  billingType: ServiceBillingType;
  billingDay?: number;                        // Día del mes de vencimiento del cobro.
  advanceNoticeDay?: number;                  // Día del mes de anticipo de cobranza / aviso (ej: 26...)
  billingFrequency?: ServiceBillingFrequency; // "mensual" | "trimestral" | "semestral" | "anual"
  contractDuration?: ServiceContractDuration; // "mensual" | "trimestral" | "semestral" | "anual" | "bianual" | "indefinido"
  contractStartDate?: string;                 // YYYY-MM-DD: Fecha de inicio del contrato
  billingPeriodStartDate?: string;            // YYYY-MM-DD: Inicio del ciclo de facturación, independiente del contrato.
  contractEndDate?: string;                   // YYYY-MM-DD: Fecha de fin de vigencia del contrato
  autoRenew?: boolean;                        // Seguimiento de renovación contractual
  automaticBillingEnabled?: boolean;          // false pausa únicamente la emisión automática
  paymentMethod?: ServicePaymentMethod;       // Forma de pago preferida del cliente para las facturas de este servicio
  serviceCategory?: ServiceCategory;          // Categoría del servicio
  cutoffDay: number;
  nodeId: string;
  nodeName: string;
  ipv4Address: string;
  ipv6Prefix?: string;
  pppoeUser: string;
  pppoePassword?: string;
  status: ServiceStatus;
  installationDate: string;
  nextRenewalDate?: string;       // YYYY-MM-DD: Fecha de próxima renovación / cobro
  lastBilledPeriod?: string;      // Ej: "2026-10" o "2026"
  isBillableInCurrentCycle?: boolean; // true = facturable, false = "No Facturado"
  excludedBillingMonths?: string[];  // Meses de inicio del ciclo excluidos, en formato YYYY-MM.
  nonBillableReason?: string;
  lastNotificationSentAt?: string;
  lastNotificationPreparedAt?: string;
  installationAddress?: string;
  coordinates?: { lat: number; lng: number };
  ontSerialNumber?: string;
  notes?: string;
  description?: string;
  ivaRate?: number;
  priceConIva?: number;
  inventoryProductId?: string;         // ID del producto en el Inventario de Servicios
  inventorySku?: string;               // SKU del servicio en inventario
  origin?: "nota_venta" | "factura" | "manual"; // Cómo ingresó el servicio
  saleInvoiceId?: string;              // ID del comprobante de venta vinculado
  saleDocNumber?: string;              // Número de documento (ej. 010-001-000000045)
  saleDate?: string;                   // Fecha de emisión de la venta
  saleStatus?: "emitida" | "pendiente_venta"; // "emitida" si tiene nota de venta / factura, "pendiente_venta" si fue asignado manualmente sin venta
  lastBilledInvoiceId?: string;        // ID de la última nota de venta o factura recurrente emitida
}

export interface ClientContactPerson {
  id: string;
  name: string;
  role?: string;
  phone: string;
  email?: string;
  address?: string;
}

export interface Client {
  id: string;
  identificationType: IdentificationType;
  identificationNumber: string;
  businessName: string;
  tradeName?: string;
  legalRepresentative?: string;
  email: string;
  phone: string;
  address: string;
  sector?: string;
  ciudad?: string;
  provincia?: string;
  tipoContribuyente?: "general" | "rimpe_emprendedor" | "rimpe_popular" | "especial";
  obligadoContabilidad?: boolean;
  agenteRetencion?: boolean;
  contribuyenteEspecial?: boolean;
  actividadEconomica?: string;
  sriValidated?: boolean;
  requiresSriBilling: boolean;
  billingRecurrence?: "mensual" | "anual" | "ocasional";
  status: "activo" | "inactivo" | "suspendido" | "retirado" | "cancelado";
  totalActiveServices: number;
  currentBalance: number;
  createdAt: string;
  updatedAt: string;
  contactName?: string;
  contactRole?: string;
  contactPhone?: string;
  contactAddress?: string;
  contacts?: ClientContactPerson[];
}

export interface Plan {
  id: string;
  name: string;
  downloadMbps: number;
  uploadMbps: number;
  defaultPrice: number;
  billingType: ServiceBillingType;
  description: string;
}

export interface ArcotelPolicy {
  id: string;
  clientId?: string;
  policyNumber: string;
  insuranceCompany: string;
  policyType: "fiel_cumplimiento" | "responsabilidad_civil" | "buen_uso_anticipo";
  titleGrantCode: string;
  startDate: string;
  expirationDate: string;
  reminderDays?: number;
  insuredAmount: number;
  status: "vigente" | "por_vencer" | "vencida";
  daysUntilExpiration: number;
  pdfUrl?: string;
  fileName?: string;
  fileSize?: string;
  byteSize?: number;
  sha256?: string;
  notes?: string;
}

export interface VaultCredential {
  id: string;
  version?: number;
  serviceName: string;
  serviceType: "sietel" | "fodetel" | "quipux" | "bdh" | "mikrotik" | "arcotel_portal" | "otro";
  portalUrl?: string;
  username: string;
  encryptedPassword?: string;
  totpSecret?: string;
  notes?: string;
  allowedRoles: UserRole[];
  lastAccessedAt?: string;
  updatedAt: string;
}

export interface NodeCarrierProvider {
  notes?: string;
  id: string;
  providerName: string;
  capacityMbps: number;
  circuitId?: string;
  ipv4Subnet?: string;
  ipv4Subnets?: string[];
  ipv6Prefix?: string;
}

export interface NodeSystemService {
  id: string;
  systemName: string;
  linkOrIp: string;
  /** Campo heredado; ya no se escribe ni se devuelve desde el servidor. */
  credentials?: string;
  username?: string;
  /** Solo se envía al guardar una contraseña nueva o en la respuesta explícita de revelación. */
  password?: string;
  /** Indica que el nodo tiene una contraseña sellada, sin exponerla. */
  hasPassword?: boolean;
  secretUnreadable?: boolean;
  notes?: string;
}

export const ECUADOR_PROVINCES = [
  "Azuay",
  "Bolívar",
  "Cañar",
  "Carchi",
  "Chimborazo",
  "Cotopaxi",
  "El Oro",
  "Esmeraldas",
  "Galápagos",
  "Guayas",
  "Imbabura",
  "Loja",
  "Los Ríos",
  "Manabí",
  "Morona Santiago",
  "Napo",
  "Orellana",
  "Pastaza",
  "Pichincha",
  "Santa Elena",
  "Santo Domingo de los Tsáchilas",
  "Sucumbíos",
  "Tungurahua",
  "Zamora Chinchipe",
] as const;

export type EcuadorProvince = (typeof ECUADOR_PROVINCES)[number];

export interface NodeLocation {
  id: string;
  version?: number;
  clientId?: string;
  clientName?: string;
  clientIds?: string[];
  name: string;
  province?: string;
  canton?: string;
  parish?: string;
  detailedAddress?: string;
  address: string;
  coordinates?: { lat: number; lng: number };
  upstreamProvider?: string;
  totalCapacityMbps: number;
  usedCapacityMbps: number;
  mikrotikIp?: string;
  status: "activo" | "suspendido" | "retirado" | "reportado" | "no_reportado" | "online" | "warning" | "offline";
  isReportedArcotel?: boolean;
  activeClientsCount?: number;
  notes?: string;
  providers?: NodeCarrierProvider[];
  services?: NodeSystemService[];
}

export interface ArcotelConcessionInfo {
  clientId?: string;
  titleName: string;
  titleDate: string;
  concessionaireCode: string;
  lastPolicyDate: string;
  reminderDays: number;
  websiteUrl: string;
  additionalFields?: { id: string; label: string; value: string }[];
}

export type ArcotelSubsystem =
  | "sietel_lopam"
  | "sietel_tarifas"
  | "sietel_usuarios"
  | "sietel_calidad"
  | "sietel_encuestas"
  | "sietel_capacidades"
  | "fodetel"
  | "contingencia"
  | "bdh"
  | "registro_infraestructura";

export interface ArcotelPeriodicFile {
  id: string;
  clientId?: string;
  byteSize?: number;
  sha256?: string;
  subsystem: ArcotelSubsystem;
  fileName: string;
  fileSize: string;
  period: string;
  uploadedAt: string;
  uploadedBy: string;
  fileType: "xlsx" | "pdf" | "docx" | "csv" | "txt";
  fileUrl?: string;
  status: "vigente" | "enviado" | "archivado";
  notes?: string;
}

export interface ClientDocumentFile {
  id: string;
  clientId: string;
  title: string;
  documentType?:
    | "contrato_adhesion"
    | "proteccion_datos"
    | "cedula_ruc"
    | "acta_entrega"
    | "comprobante_pago"
    | "ficha_tecnica"
    | "otro"
    | string;
  folderName?: string;     // Carpeta / Directorio (ej. "Contratos", "Facturación & Pagos", "Actas de Entrega", "General")
  fileName: string;
  fileSize: string;
  uploadedAt: string;
  fileUrl?: string;
  notes?: string;
  shareToken?: string;     // Token privado de acceso para compartir
  isShared?: boolean;      // Si está habilitado para compartir por link privado
}

export interface IpPool {
  id: string;
  name: string;
  subnetCidr: string;
  gateway: string;
  type: "cgnat" | "publica_fija" | "ipv6_pool";
  totalIpsCount: number;
  usableIpsCount: number;
  assignedIpsCount: number;
  nodeId: string;
}

export type TicketPriority = "baja" | "media" | "alta" | "critica";
export type TicketStatus =
  | "abierto"
  | "en_progreso"
  | "respondido"
  | "en_espera"
  | "respuesta_cliente"
  | "resuelto"
  | "cerrado";

export type TicketDepartment = string;

export interface TicketDepartmentRecord {
  id: string;
  name: string;
  active: boolean;
  version?: number;
}

export type TicketCategory = "corte_fibra" | "atenuacion_alta" | "configuracion_ip" | "facturacion" | "otro";

/** Asunto / motivo de ticket configurable por el administrador */
export interface TicketSubject {
  id: string;
  name: string;
  category: TicketCategory;
  defaultDepartment: TicketDepartment;
}

export interface TicketMessage {
  id: string;
  authorId: string;
  authorName: string;
  authorRole?: "cliente" | "staff" | "admin" | "tecnico";
  body: string;
  createdAt: string;
  isInternal?: boolean; // WHMCS: Nota interna privada vs respuesta al cliente
  attachmentName?: string;
  attachmentUrl?: string;
}

export interface Ticket {
  id: string;
  ticketNumber: string;
  previousTicketNumber?: string;
  duplicateOfTicketId?: string;
  duplicateOfTicketNumber?: string;
  messages?: TicketMessage[];
  clientId: string;
  clientName: string;
  clientEmail?: string;
  clientPhone?: string;
  clientAddress?: string;
  serviceId?: string;
  serviceName?: string;
  department?: TicketDepartment;
  title: string;
  description: string;
  category: "corte_fibra" | "atenuacion_alta" | "configuracion_ip" | "facturacion" | "otro";
  priority: TicketPriority;
  status: TicketStatus;
  assignedToId?: string;
  assignedToName?: string;
  createdAt: string;
  updatedAt?: string;
  lastReplyAt?: string;
  lastReplier?: string;
  resolvedAt?: string;
  resolutionNotes?: string;
  nodeName?: string;
}

export interface Expense {
  version?: number;
  status?: "registrado" | "anulado";
  bankAccountId?: string;
  movementId?: string;
  id: string;
  supplierId?: string;
  supplierRuc?: string;
  supplierName: string;
  category: string;
  amount: number;
  description: string;
  expenseDate: string;
  nodeId?: string;
  paymentMethod: "transferencia" | "tarjeta_credito" | "efectivo";
  invoiceNumber?: string;
}

export interface MonthlyCharge {
  id: string;
  clientId: string;
  clientName: string;
  clientRuc: string;
  month: number;
  year: number;
  serviceDescription: string;
  subtotal: number;
  ivaAmount: number;
  total: number;
  status: "pendiente" | "pagado" | "anulado" | "parcial";
  paymentDate?: string;
  paymentMethod?: string;
  /** Forma de pago pactada al asignar el servicio; preselecciona el cobro sin aplicarlo. */
  expectedPaymentMethod?: string;
  paymentReference?: string;
  maxPaymentDate?: string;
  paidAmount?: number;
  balanceRemaining?: number;
  parentChargeId?: string;
  isOccasional?: boolean;
  invoiceNumber: string;
  /** Comprobante de venta (Nota de Venta / Factura) al que está ligado este cobro */
  invoiceId?: string;
  /** Fecha de emisión del comprobante de venta */
  saleDate?: string;
  /** Historial de abonos / cobros registrados contra este comprobante */
  payments?: ChargePayment[];
  notes?: string;
}

/** Abono o cobro registrado contra un comprobante de venta */
export interface ChargePayment {
  status?: "reversed";
  voidedAt?: string;
  id: string;
  date: string;
  amount: number;
  method: string;
  reference?: string;
  bankAccountId?: string;
  bankAccountName?: string;
  /** Movimiento financiero generado (si el dinero ingresó en este momento) */
  movementId?: string;
  /** Si el abono proviene de un pago anticipado del cliente */
  advanceId?: string;
  /** Tipo de abono: pago monetario normal o retención tributaria SRI recibida del cliente */
  entryType?: "payment" | "withholding";
  /** Valor retenido de Impuesto a la Renta (crédito tributario SRI) */
  withholdingIrAmount?: number;
  /** Valor retenido de IVA (crédito tributario SRI) */
  withholdingIvaAmount?: number;
  /** N.º de autorización o clave de acceso del comprobante de retención SRI */
  withholdingAuthorization?: string;
  notes?: string;
}

/** Pago anticipado de un cliente (1, 2 o más meses por adelantado) */
export interface ClientAdvance {
  version?: number;
  deletedAt?: string;
  correctionReason?: string;
  sourcePaymentId?: string;
  sourceChargeId?: string;
  id: string;
  clientId: string;
  clientName: string;
  clientRuc: string;
  date: string;
  amount: number;
  remaining: number;
  monthsCovered: number;
  method: string;
  reference?: string;
  bankAccountId?: string;
  bankAccountName?: string;
  movementId?: string;
  notes?: string;
  status: "vigente" | "aplicado" | "anulado";
  refundedAmount?: number;
  applications: { id?: string; chargeId: string; invoiceNumber: string; amount: number; date: string; status?: "reversed" }[];
}

export interface AuditLog {
  id: string;
  userId: string;
  userEmail: string;
  userRole: UserRole;
  action:
    | "LOGIN"
    | "LOGOUT"
    | "VIEW_VAULT_PASSWORD"
    | "UPDATE_VAULT"
    | "GENERATE_DOC"
    | "CREATE_CLIENT"
    | "UPDATE_CLIENT"
    | "CREATE_EXPENSE"
    | "EXPORT_BILLING"
    | "CREATE_USER"
    | "UPDATE_USER"
    | "DELETE_USER"
    | "EXPORT_FINANCE"
    | "EXPORT_ARCOTEL"
    | "SECURITY_ALERT"
    | "SECURITY_LOCKDOWN"
    | "LOGIN_RECHAZADO"
    | "LOGIN_FAILED";
  resource: string;
  details: string;
  timestamp: string;
}

// ==========================================
// CLIENT-CENTRIC 360° EXTENSION TYPES
// ==========================================

export type ProjectBoardFlow = "isp_tecnico" | "general";

export type ProjectKanbanColumn =
  // Fases Técnicas de Infraestructura
  | "factibilidad"
  | "tendido_fibra"
  | "fusion_splitters"
  | "instalacion_ont"
  | "pruebas_homologacion"
  | "completado"
  // Flujo General de Proyectos
  | "por_iniciar"
  | "en_progreso"
  | "en_pausa"
  | "finalizado";

export interface ProjectChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface ProjectNoteItem {
  id: string;
  authorName: string;
  authorRole?: string;
  content: string;
  createdAt: string;
}

export interface ProjectCustomColumn {
  id: string;
  label: string;
  color: "slate" | "blue" | "amber" | "emerald" | "purple" | "rose" | "indigo";
}

export type ProjectStatus =
  | "inicio"
  | "en_proceso"
  | "revision"
  | "terminado"
  | "en_pausa"
  | "cancelado";

export interface Project {
  id: string;
  title: string;
  description: string;
  type: "cliente" | "infraestructura_interna";
  clientId?: string;
  clientName?: string;
  nodeId?: string;
  nodeName?: string;
  startDate: string;
  endDate: string;
  estimatedBudget: number;
  executedCost: number;
  status: ProjectStatus;
  columns: ProjectCustomColumn[];
  isDeleted: boolean;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ClientProjectTask {
  id: string;
  projectId?: string;
  projectName?: string;
  isDeleted?: boolean;
  // Vinculación
  type?: "cliente" | "infraestructura_interna";
  clientId?: string;
  clientName?: string;
  nodeId?: string;
  nodeName?: string;

  title: string;
  description: string;
  boardFlow?: ProjectBoardFlow; // 'isp_tecnico' (default) | 'general'
  column: ProjectKanbanColumn | string;
  priority: "baja" | "media" | "alta" | "urgente";
  assignedTo: string;
  assignedToId?: string;
  dueDate: string;
  startDate?: string;

  // Control Financiero / Presupuestario
  estimatedBudget?: number; // Presupuesto asignado ($ USD)
  executedCost?: number;    // Costo real ejecutado ($ USD)

  // Subtareas y Bitácora
  checklist: ProjectChecklistItem[];
  notesThread?: ProjectNoteItem[];
  notes?: string;

  // Trámites vinculados a la tarea
  tramiteIds?: string[];

  createdAt: string;
  updatedAt: string;
}

export interface QuoteOrderItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface ClientQuoteOrder {
  id: string;
  clientId: string;
  clientName: string;
  clientRuc: string;
  quoteNumber: string;
  title: string;
  items: QuoteOrderItem[];
  subtotal: number;
  ivaAmount: number;
  total: number;
  status: "borrador" | "enviada" | "aprobada" | "orden_pedido" | "facturada";
  validUntil: string;
  notes?: string;
  createdAt: string;
}

export interface ClientVaultItem {
  id: string;
  version?: number;
  clientId: string;
  serviceName: string;
  category: "ont_router" | "wifi" | "pppoe" | "cctv_camaras" | "vpn_remoto" | "otro";
  username: string;
  encryptedPassword?: string;
  ipAddress?: string;
  port?: number;
  notes?: string;
  updatedAt: string;
}

export interface ClientContractInfo {
  id: string;
  clientId: string;
  contractNumber: string;
  arcotelHomologationCode: string;
  planName: string;
  signedDate: string;
  expirationDate: string;
  renewalDate?: string;
  status: "vigente" | "por_renovar" | "vencido";
  monthlyPrice: number;
  notes?: string;
}

export interface HostingDomainRecord {
  id: string;
  clientId?: string;
  clientName: string;
  serviceType: "hosting" | "dominio" | "ssl" | "servidor";
  domainOrService: string;
  provider: string;
  registrationDate: string;
  expirationDate: string;
  daysUntilExpiration: number;
  annualCost: number;
  status: "activo" | "por_vencer" | "vencido";
  autoRenew: boolean;
  alertDaysBefore: number;
  contactEmail: string;
  notes?: string;
}

export interface RegulatoryTramite {
  id: string;
  clientId?: string;
  clientName?: string;
  taskId?: string;
  taskTitle?: string;
  projectId?: string;
  projectName?: string;
  code: string;
  documentNumber: string;
  reason: string;
  submissionDate: string;
  entity: string;
  dynamicStatus: "ingresado" | "en_revision" | "observado" | "subsanado" | "aprobado" | "finalizado" | "archivado";
  assignedTo: string;
  priority: "normal" | "alta" | "urgente";
  notes?: string;
  history?: {
    date: string;
    status: string;
    note: string;
    author: string;
  }[];
  createdAt: string;
  updatedAt: string;
}

export * from './inventory';
export * from './billing';
export * from './purchases';
