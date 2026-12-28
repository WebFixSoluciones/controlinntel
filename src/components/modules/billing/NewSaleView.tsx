"use client";

import { searchClients } from "@/lib/client-search";
import { ActionIconButton } from "@/components/ui/ActionIconButton";
import { BackButton } from "@/components/ui/BackButton";

import React, { useState, useMemo, useRef, useEffect } from "react";
import Link from "next/link";
import { useApp } from "@/lib/state";
import { canTradeWithClient } from "@/lib/sales-policy";
import { api } from "@/lib/api-client";
import { getEcuadorDate } from "@/lib/date-utils";
import { maxPaymentDateAllowed } from "@/lib/commercial-core";
import { downloadAuthorizedFiscalXml } from "@/lib/api-client";
import { useToast } from "@/lib/toast-context";
import { InvoiceItem, SriInvoice, Client, InventoryProduct } from "@/types";
import { canUser, canAccessRoute, canAccessSubmodule } from "@/lib/permissions";
import { Plus, Trash2, Search, UserPlus, CheckCircle2, Zap, CreditCard, Banknote, Landmark, Clock, FileCode2, Terminal, ShieldCheck, FolderArchive, Package, AlertCircle, X, UserCheck, Sparkles, Loader2, Receipt, Printer, Download, Copy, Check, Share2, Mail, Send, ChevronDown, ChevronUp, Save, Ban, DollarSign, Tag, ExternalLink } from "lucide-react";
import {

  validarIdentificacionEcuador,
  formatearSecuencialSRI,
  consultarRucSri,
  limpiarIdentificacion,
  limpiarTextoSri,
  limpiarEmailSri,
} from "@/lib/sri-service";
import { RidePreviewModal } from "./RidePreviewModal";
import { ConvertToSriInvoiceModal } from "../sales/ConvertToSriInvoiceModal";
import { ChargePaymentModal } from "../finance/ChargePaymentModal";
import { availableClientCredit } from "@/lib/client-credit";
import { chargeBalance, money, addDays, validDate } from "@/lib/commercial-core";
import { calculatePriceWithTax, calculatePriceWithoutTax, inclusiveUnitPrice } from "@/lib/pricing";
import { calculateSale } from "@/lib/sale-calculation";
import { canCreateSalesClient } from "@/lib/sales-workspace";
import { canReadCollection } from "@/lib/persistence-contracts";
import { Badge } from "@/components/ui/Badge";

interface NewSaleViewProps {
  onBack: () => void;
  onSuccess: (invoice: SriInvoice) => void;
  initialClientId?: string;
  initialDocType?: string;
  initialItems?: InvoiceItem[];
  initialOrderNumber?: string;
  initialNotes?: string;
}

type DiscountMode = "none" | "percentage" | "amount" | "no_iva";

interface CartLineItem {
  id: string;
  productId: string;
  sku: string;
  name: string;
  description: string;
  unit: string;
  quantity: number;
  unitPrice: number; // Precio base sin IVA
  unitPriceWithTax?: number;
  ivaRate: number;   // 15, 5, 0
  discountType: "percentage" | "amount" | "no_iva";
  discountInput: number;
  serialNumbers: string[];
}

export const SALE_DRAFT_STORAGE_KEY = "inntel_new_sale_draft_v1";

interface SaleDraftData {
  updatedAt: string;
  selectedClientId: string;
  isConsumidorFinal: boolean;
  clientSearch: string;
  documentType: "factura" | "nota_venta";
  issueDate: string;
  administrativePeriod?: string;
  selectedEstablecimiento: string;
  warehouseId: string;
  showAdditionalInfo: boolean;
  orderNumber: string;
  notes: string;
  cartItems: CartLineItem[];
  globalDiscountType: DiscountMode;
  globalDiscountValue: number;
  activeMethods: {
    efectivo: boolean;
    transferencia: boolean;
    tarjeta: boolean;
    credito: boolean;
  };
  paymentValues: {
    efectivo: string;
    transferencia: string;
    tarjeta: string;
    credito: string;
  };
  selectedBankAccountId: string;
  transferenciaRef: string;
  transferenciaFecha?: string;
  tarjetaRef: string;
  paymentTermDays: number;
  creditDueDate: string;
  creditNotes: string;
}

export function NewSaleView({
  onBack,
  onSuccess,
  initialClientId,
  initialDocType,
  initialItems,
  initialOrderNumber,
  initialNotes,
}: NewSaleViewProps) {
  const {
    clients,
    clientServices,
    suppliers,
    addClient,
    updateClient,
    inventoryProducts,
    addInventoryProduct,
    inventoryCategories,
    inventoryWarehouses,
    sriCompanyConfig,
    billingInvoices,
    bankAccounts,
    clientAdvances,
    monthlyCharges,
    createInvoice,
    updateInvoiceStatus,
    currentUser,
  } = useApp();
  const { showSuccess, showError, showWarning } = useToast();

  const canOpenClientView = (tab: string) => canAccessRoute(currentUser, "/clientes") && canAccessSubmodule(currentUser, "abonados", tab);
  const canCreateClient = canCreateSalesClient(currentUser);
  const canEditPrices = canUser(currentUser, "ventas", "canEditPrices");
  const canApplyDiscounts = canUser(currentUser, "ventas", "canApplyDiscounts");
  const canCreateQuickProduct = canUser(currentUser, "inventarios", "canCreateProduct");
  const canCreateQuickService = canUser(currentUser, "inventarios", "canCreateService");

  const clientSearchInputRef = useRef<HTMLInputElement>(null);
  const productSearchInputRef = useRef<HTMLInputElement>(null);
  const clientDropdownRef = useRef<HTMLDivElement>(null);
  const productDropdownRef = useRef<HTMLDivElement>(null);

  // Cerrar dropdowns de búsqueda al hacer clic fuera o presionar Escape
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (clientDropdownRef.current && !clientDropdownRef.current.contains(target)) {
        setShowClientDropdown(false);
      }
      if (productDropdownRef.current && !productDropdownRef.current.contains(target)) {
        setShowProductDropdown(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowClientDropdown(false);
        setShowProductDropdown(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // ==========================================
  // PASO DEL FLUJO (1 = Registro, 2 = Comprobante Emitido)
  // ==========================================
  const [currentStep, setCurrentStep] = useState<1 | 2>(1);
  const [emittedInvoice, setEmittedInvoice] = useState<SriInvoice | null>(null);

  // Visor RIDE / Ticket en Paso 2
  const [isRideModalOpen, setIsRideModalOpen] = useState(false);
  const [rideModalFormat, setRideModalFormat] = useState<"ride" | "ticket">("ride");
  const [copiedAccessKey, setCopiedAccessKey] = useState(false);
  const [isConvertSriOpen, setIsConvertSriOpen] = useState(false);
  const [showChargePayment, setShowChargePayment] = useState(false);

  // Panel de correo en Paso 2
  const [emailStatus, setEmailStatus] = useState<"sent" | "sending" | "idle">("idle");
  const [customCopyEmail, setCustomCopyEmail] = useState("");
  const [isSendingCustomEmail, setIsSendingCustomEmail] = useState(false);

  // ==========================================
  // ESTADO PASO 1: CLIENTE Y DOCUMENTO
  // ==========================================
  const [selectedClientId, setSelectedClientId] = useState<string>(initialClientId || "");
  const [isConsumidorFinal, setIsConsumidorFinal] = useState<boolean>(false);
  const [clientSearch, setClientSearch] = useState("");
  const [showClientDropdown, setShowClientDropdown] = useState(false);

  const [documentType, setDocumentType] = useState<"factura" | "nota_venta">("nota_venta");
  const [issueDate, setIssueDate] = useState(getEcuadorDate());
  const [administrativePeriod, setAdministrativePeriod] = useState("");
  const [selectedEstablecimiento, setSelectedEstablecimiento] = useState(
    sriCompanyConfig?.establecimiento || "010"
  );
  const [warehouseId, setWarehouseId] = useState(
    inventoryWarehouses[0]?.id || "wh-central"
  );

  // Datos adicionales opcionales
  const [showAdditionalInfo, setShowAdditionalInfo] = useState(
    Boolean(initialOrderNumber || initialNotes)
  );
  const [orderNumber, setOrderNumber] = useState(initialOrderNumber || "");
  const [notes, setNotes] = useState(initialNotes || "");

  // ==========================================
  // ESTADO PASO 1: PRODUCTOS Y DESCUENTOS
  // ==========================================
  const [productSearch, setProductSearch] = useState("");
  const [showProductDropdown, setShowProductDropdown] = useState(false);
  const [cartItems, setCartItems] = useState<CartLineItem[]>(() => {
    if (initialItems && initialItems.length > 0) {
      return initialItems.map((it) => ({
        id: it.id || `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        productId: it.productId || "",
        sku: it.sku || "SRV-001",
        name: it.name,
        description: it.description || "",
        unit: it.unit || "unidad",
        quantity: it.quantity || 1,
        unitPrice: it.unitPrice || 0,
        unitPriceWithTax: it.unitPriceWithTax,
        ivaRate: it.ivaRate ?? 15,
        discountType: it.discountExact !== undefined ? "amount" : it.discountType || (it.discount > 0 ? "amount" : "percentage"),
        discountInput: it.discountExact ?? it.discountInput ?? (it.discount || 0),
        serialNumbers: it.serialNumbers || [],
      }));
    }
    return [];
  });

  // Descuento General
  const [globalDiscountType, setGlobalDiscountType] = useState<DiscountMode>("none");
  const [globalDiscountValue, setGlobalDiscountValue] = useState<number>(0);

  // Modal de descuento por ítem
  const [editingDiscountIndex, setEditingDiscountIndex] = useState<number | null>(null);
  const [itemModalDiscType, setItemModalDiscType] = useState<"percentage" | "amount" | "no_iva">("percentage");
  const [itemModalDiscValue, setItemModalDiscValue] = useState<string>("");

  // ==========================================
  // ESTADO PASO 1: MULTIPAGO Y CRÉDITO
  // ==========================================
  const [activeMethods, setActiveMethods] = useState<{
    efectivo: boolean;
    transferencia: boolean;
    tarjeta: boolean;
    credito: boolean;
  }>({
    efectivo: false,
    transferencia: false,
    tarjeta: false,
    credito: false,
  });

  const [paymentValues, setPaymentValues] = useState<{
    efectivo: string;
    transferencia: string;
    tarjeta: string;
    credito: string;
  }>({
    efectivo: "",
    transferencia: "",
    tarjeta: "",
    credito: "",
  });

  const [selectedBankAccountId, setSelectedBankAccountId] = useState<string>(
    bankAccounts[0]?.id || ""
  );
  const [transferenciaRef, setTransferenciaRef] = useState("");
  const [transferenciaFecha, setTransferenciaFecha] = useState("");
  const [tarjetaRef, setTarjetaRef] = useState("");
  const [paymentTermDays, setPaymentTermDays] = useState(30);
  const [creditDueDate, setCreditDueDate] = useState(() => {
    return addDays(getEcuadorDate(), 30);
  });
  const [creditNotes, setCreditNotes] = useState("");
  const [showCreditModal, setShowCreditModal] = useState(false);

  // ==========================================
  // AUTOGUARDADO Y RECUPERACIÓN DE BORRADOR (DRAFT)
  // ==========================================
  const [restoredDraftInfo, setRestoredDraftInfo] = useState<{
    savedAt: string;
    itemsCount: number;
    clientName?: string;
  } | null>(null);
  const [lastSavedTime, setLastSavedTime] = useState<string | null>(null);
  const isInitialMount = useRef(true);

  // 1. Restaurar borrador al entrar si no se pasaron ítems iniciales
  useEffect(() => {
    if (initialItems && initialItems.length > 0) return;
    if (typeof window === "undefined") return;

    try {
      const raw = localStorage.getItem(SALE_DRAFT_STORAGE_KEY);
      if (!raw) return;
      const draft: SaleDraftData = JSON.parse(raw);
      if (!draft) return;

      const hasRecoverableContent =
        (draft.cartItems && draft.cartItems.length > 0) ||
        Boolean(draft.selectedClientId) ||
        draft.isConsumidorFinal ||
        (draft.notes && draft.notes.trim().length > 0);

      if (!hasRecoverableContent) return;

      if (draft.selectedClientId) setSelectedClientId(draft.selectedClientId);
      if (draft.isConsumidorFinal) setIsConsumidorFinal(draft.isConsumidorFinal);
      if (draft.clientSearch) setClientSearch(draft.clientSearch);
      if (draft.documentType) setDocumentType(draft.documentType);
      if (draft.issueDate) setIssueDate(draft.issueDate);
      setAdministrativePeriod(draft.administrativePeriod || "");
      if (draft.selectedEstablecimiento) setSelectedEstablecimiento(draft.selectedEstablecimiento);
      if (draft.warehouseId) setWarehouseId(draft.warehouseId);
      if (draft.showAdditionalInfo !== undefined) setShowAdditionalInfo(draft.showAdditionalInfo);
      if (draft.orderNumber) setOrderNumber(draft.orderNumber);
      if (draft.notes) setNotes(draft.notes);
      if (draft.cartItems && draft.cartItems.length > 0) setCartItems(draft.cartItems);
      if (draft.globalDiscountType) setGlobalDiscountType(draft.globalDiscountType);
      if (draft.globalDiscountValue !== undefined) setGlobalDiscountValue(draft.globalDiscountValue);
      if (draft.activeMethods) setActiveMethods(draft.activeMethods);
      if (draft.paymentValues) setPaymentValues(draft.paymentValues);
      if (draft.selectedBankAccountId) setSelectedBankAccountId(draft.selectedBankAccountId);
      if (draft.transferenciaRef) setTransferenciaRef(draft.transferenciaRef);
      setTransferenciaFecha(draft.transferenciaFecha || "");
      if (draft.tarjetaRef) setTarjetaRef(draft.tarjetaRef);
      if (draft.paymentTermDays) setPaymentTermDays(draft.paymentTermDays);
      if (draft.creditDueDate) setCreditDueDate(draft.creditDueDate);
      if (draft.creditNotes) setCreditNotes(draft.creditNotes);

      const clientMatch = clients.find((c) => c.id === draft.selectedClientId);
      setRestoredDraftInfo({
        savedAt: draft.updatedAt,
        itemsCount: draft.cartItems?.length || 0,
        clientName: clientMatch?.businessName || (draft.isConsumidorFinal ? "Consumidor Final" : undefined),
      });
      if (draft.updatedAt) {
        setLastSavedTime(
          new Date(draft.updatedAt).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" })
        );
      }
    } catch (e) {
      console.warn("No se pudo restaurar el borrador previo:", e);
    }
  }, []);

  // 2. Guardar borrador automáticamente al cambiar cualquier parámetro
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    if (currentStep !== 1) return;

    const hasContent =
      cartItems.length > 0 ||
      Boolean(selectedClientId) ||
      isConsumidorFinal ||
      notes.trim().length > 0 ||
      orderNumber.trim().length > 0;

    if (!hasContent) {
      localStorage.removeItem(SALE_DRAFT_STORAGE_KEY);
      setLastSavedTime(null);
      return;
    }

    const timer = setTimeout(() => {
      try {
        const draft: SaleDraftData = {
          updatedAt: new Date().toISOString(),
          selectedClientId,
          isConsumidorFinal,
          clientSearch,
          documentType,
          issueDate,
          administrativePeriod,
          selectedEstablecimiento,
          warehouseId,
          showAdditionalInfo,
          orderNumber,
          notes,
          cartItems,
          globalDiscountType,
          globalDiscountValue,
          activeMethods,
          paymentValues,
          selectedBankAccountId,
          transferenciaRef,
          transferenciaFecha,
          tarjetaRef,
          paymentTermDays,
          creditDueDate,
          creditNotes,
        };
        localStorage.setItem(SALE_DRAFT_STORAGE_KEY, JSON.stringify(draft));
        const now = new Date();
        setLastSavedTime(
          now.toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" })
        );
      } catch (e) {
        console.warn("Error autoguardando borrador de venta:", e);
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [
    currentStep,
    selectedClientId,
    isConsumidorFinal,
    clientSearch,
    documentType,
    issueDate,
    administrativePeriod,
    selectedEstablecimiento,
    warehouseId,
    showAdditionalInfo,
    orderNumber,
    notes,
    cartItems,
    globalDiscountType,
    globalDiscountValue,
    activeMethods,
    paymentValues,
    selectedBankAccountId,
    transferenciaRef,
    transferenciaFecha,
    tarjetaRef,
    paymentTermDays,
    creditDueDate,
    creditNotes,
  ]);

  // 3. Descartar borrador y limpiar venta
  const handleDiscardDraft = () => {
    if (typeof window !== "undefined") {
      localStorage.removeItem(SALE_DRAFT_STORAGE_KEY);
    }
    setCartItems([]);
    setSelectedClientId("");
    setIsConsumidorFinal(false);
    setClientSearch("");
    setOrderNumber("");
    setAdministrativePeriod("");
    setNotes("");
    setGlobalDiscountType("none");
    setGlobalDiscountValue(0);
    setActiveMethods({ efectivo: false, transferencia: false, tarjeta: false, credito: false });
    setPaymentValues({ efectivo: "", transferencia: "", tarjeta: "", credito: "" });
    setTransferenciaRef("");
    setTransferenciaFecha("");
    setTarjetaRef("");
    setCreditNotes("");
    setRestoredDraftInfo(null);
    setLastSavedTime(null);
    showSuccess("Borrador Descartado", "El formulario de venta ha vuelto a estar en blanco.");
  };

  // 4. Advertencia antes de cerrar pestaña si hay venta activa
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (currentStep === 1 && (cartItems.length > 0 || selectedClientId)) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [currentStep, cartItems.length, selectedClientId]);

  // ==========================================
  // MODALES DE APOYO (CLIENTE, PRODUCTO, VALIDACIÓN, CONFIRMACIÓN)
  // ==========================================
  // Nuevo Cliente Rápido
  const [showNewClientModal, setShowNewClientModal] = useState(false);
  const [newClientName, setNewClientName] = useState("");
  const [newClientTradeName, setNewClientTradeName] = useState("");
  const [newClientLegalRep, setNewClientLegalRep] = useState("");
  const [newClientType, setNewClientType] = useState<"RUC" | "CEDULA" | "PASAPORTE">("RUC");
  const [newClientRuc, setNewClientRuc] = useState("");
  const [newClientEmail, setNewClientEmail] = useState("");
  const [newClientPhone, setNewClientPhone] = useState("");
  const [newClientAddress, setNewClientAddress] = useState("Quito, Ecuador");
  const [newClientSector, setNewClientSector] = useState("");
  const [newClientSriMeta, setNewClientSriMeta] = useState<{
    tipoContribuyente?: "general" | "rimpe_emprendedor" | "rimpe_popular" | "especial";
    obligadoContabilidad?: boolean;
    agenteRetencion?: boolean;
    actividadEconomica?: string;
    sriValidated?: boolean;
  }>({});
  const [isLookingUpSri, setIsLookingUpSri] = useState(false);

  // Búsqueda Avanzada de Productos
  const [showCatalogModal, setShowCatalogModal] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogCategory, setCatalogCategory] = useState("all");

  // Crear Producto Rápido
  const [showQuickProductModal, setShowQuickProductModal] = useState(false);
  const [quickProdType, setQuickProdType] = useState<"producto" | "servicio">(canCreateQuickProduct ? "producto" : "servicio");
  const [quickProdCategoryId, setQuickProdCategoryId] = useState("");
  const [quickProdName, setQuickProdName] = useState("");
  const [quickProdSku, setQuickProdSku] = useState("");
  const [quickProdPrice, setQuickProdPrice] = useState("");
  const [quickProdCost, setQuickProdCost] = useState("");
  const [quickProdStock, setQuickProdStock] = useState("0");
  const [quickProdIva, setQuickProdIva] = useState<0 | 5 | 15>(15);
  const [quickProdTracksStock, setQuickProdTracksStock] = useState(canCreateQuickProduct);
  const [isCreatingProduct, setIsCreatingProduct] = useState(false);
  const quickProductPending = useRef(false);
  const quickProductCategories = inventoryCategories.filter(category => category.itemType === "ambos" || category.itemType === quickProdType);

  const changeQuickProductType = (type: "producto" | "servicio") => {
    setQuickProdType(type);
    setQuickProdTracksStock(type === "producto");
    setQuickProdStock("0");
    if (!inventoryCategories.some(category => category.id === quickProdCategoryId && (category.itemType === "ambos" || category.itemType === type))) {
      setQuickProdCategoryId("");
    }
  };

  // Diálogo de Validación
  const [validationDialog, setValidationDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    actionLabel: string;
    targetSection: "client" | "products" | "payment" | "switch_nota_venta";
  } | null>(null);

  // Diálogo de Confirmación
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    mode: "emit" | "draft" | "void";
    title: string;
    message: string;
  } | null>(null);

  // Consola SRI en vivo
  const [isProcessing, setIsProcessing] = useState(false);
  const [sriLogs, setSriLogs] = useState<string[]>([]);

  // ==========================================
  // DATOS DERIVADOS: CLIENTE Y SECUENCIAL
  // ==========================================
  const selectedClient: Client | null = useMemo(() => {
    if (isConsumidorFinal) {
      return {
        id: "cf-9999999999999",
        identificationType: "CEDULA",
        identificationNumber: "9999999999999",
        businessName: "CONSUMIDOR FINAL",
        email: "consumidor@final.ec",
        phone: "9999999999",
        address: "ECUADOR",
        requiresSriBilling: false,
        status: "activo",
        totalActiveServices: 0,
        currentBalance: 0,
        createdAt: "",
        updatedAt: "",
      };
    }
    return clients.find((c) => c.id === selectedClientId && canTradeWithClient(c)) || null;
  }, [clients, selectedClientId, isConsumidorFinal]);

  const canViewClientCredit = Boolean(currentUser && canReadCollection(currentUser, "clientAdvances"));
  const clientCredit = availableClientCredit(clientAdvances, selectedClient?.id || "");
  const clientDebt = canReadCollection(currentUser, "monthlyCharges") ? money(monthlyCharges.filter(charge => charge.clientId === selectedClient?.id)
    .reduce((sum, charge) => sum + chargeBalance(charge), 0)) : Number(selectedClient?.currentBalance || 0);
  const emittedCharge = monthlyCharges.find(charge => charge.invoiceId === (emittedInvoice?.relatedSaleId || emittedInvoice?.id) && charge.status !== "anulado");

  const recurringServicesInCart = selectedClient ? clientServices.filter(service =>
    service.clientId === selectedClient.id && service.status !== "retirado" &&
    cartItems.some(item => item.productId === service.inventoryProductId || item.productId === service.planId)
  ) : [];
  const recurringServiceIds = new Set(recurringServicesInCart.map(service => service.id));
  const lastCancelledPeriod = billingInvoices
    .filter(invoice => invoice.clientId === selectedClientId && invoice.documentType === "nota_venta" && invoice.status === "anulada")
    .flatMap(invoice => (invoice.items || []).filter(item => item.serviceId && recurringServiceIds.has(item.serviceId) && item.periodStart)
      .map(item => item.periodStart!.slice(0, 7)))
    .sort().at(-1);
  const recurringParams = new URLSearchParams({ sub: "recurrentes", cliente: selectedClientId });
  if (lastCancelledPeriod) recurringParams.set("periodo", lastCancelledPeriod);
  for (const id of recurringServiceIds) recurringParams.append("servicio", id);
  const recurringHref = `/ventas?${recurringParams}`;

  const filteredClients = useMemo(() => {
    const eligible = clients.filter(canTradeWithClient);
    return (clientSearch.trim() ? searchClients(eligible, clientSearch) : eligible).slice(0, 8);
  }, [clients, clientSearch]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const sellable = inventoryProducts.filter(product => product.status !== "inactivo" && Number.isFinite(product.salePrice));
    if (!q) return sellable.slice(0, 8);
    return sellable
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q)
      )
      .slice(0, 10);
  }, [inventoryProducts, productSearch]);

  const catalogFilteredProducts = useMemo(() => {
    return inventoryProducts.filter((p) => {
      if (p.status === "inactivo" || !Number.isFinite(p.salePrice)) return false;
      const q = catalogSearch.trim().toLowerCase();
      const matchQ =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q);
      const matchCat = catalogCategory === "all" || p.categoryId === catalogCategory;
      return matchQ && matchCat;
    });
  }, [inventoryProducts, catalogSearch, catalogCategory]);

  // Vista previa del próximo secuencial según Tipo de Documento
  const nextSequentialPreview = useMemo(() => {
    const estab = selectedEstablecimiento || sriCompanyConfig.establecimiento || "010";
    const pto = sriCompanyConfig.puntoEmision || "001";
    if (documentType === "nota_venta") {
      const startFromNota = (sriCompanyConfig.secuencialNotaVenta || 1) - 1;
      const maxNota = billingInvoices
        .filter((inv) => inv.documentType === "nota_venta" && inv.status !== "borrador")
        .reduce((max, inv) => {
          const parts = (inv.documentNumber || "").split("-");
          const num = parseInt(parts[2] || "0", 10);
          return !isNaN(num) && num > max ? num : max;
        }, 0);
      return formatearSecuencialSRI(Math.max(maxNota, startFromNota) + 1, estab, pto);
    } else {
      const startFromFac = (sriCompanyConfig.secuencialFactura || 1) - 1;
      const maxFac = billingInvoices
        .filter((inv) => (inv.documentType || "factura") === "factura" && inv.status !== "borrador")
        .reduce((max, inv) => {
          const parts = (inv.documentNumber || "").split("-");
          const num = parseInt(parts[2] || "0", 10);
          return !isNaN(num) && num > max ? num : max;
        }, 0);
      return formatearSecuencialSRI(Math.max(maxFac, startFromFac) + 1, estab, pto);
    }
  }, [documentType, selectedEstablecimiento, sriCompanyConfig, billingInvoices]);

  // ==========================================
  // MOTOR DE CÁLCULO DE ÍTEMS Y DESCUENTOS (CON "QUITAR IVA")
  // ==========================================
  const calculatedTotals = useMemo(() => { const result = calculateSale(cartItems.map(item => ({ ...item, warehouseId })), globalDiscountType, globalDiscountValue); return { ...result, items: result.items as InvoiceItem[] }; }, [cartItems, globalDiscountType, globalDiscountValue, warehouseId]);

  // ==========================================
  // CÁLCULO DE MULTIPAGO Y VUELTO
  // ==========================================
  const paymentSummary = useMemo(() => {
    const ef = activeMethods.efectivo ? Math.max(0, parseFloat(paymentValues.efectivo) || 0) : 0;
    const tr = activeMethods.transferencia ? Math.max(0, parseFloat(paymentValues.transferencia) || 0) : 0;
    const tj = activeMethods.tarjeta ? Math.max(0, parseFloat(paymentValues.tarjeta) || 0) : 0;
    const cr = activeMethods.credito ? Math.max(0, parseFloat(paymentValues.credito) || 0) : 0;

    // Si solo efectivo está activo y aún no han digitado monto, asumimos cubierto exacto cuando pulsan o muestran placeholder
    const totalEntered = Math.round((ef + tr + tj + cr) * 100) / 100;
    const totalSale = calculatedTotals.total;
    const diff = Math.round((totalEntered - totalSale) * 100) / 100;

    const change = diff > 0 ? diff : 0;
    const missing = diff < 0 ? Math.abs(diff) : 0;

    return {
      efectivo: ef,
      transferencia: tr,
      tarjeta: tj,
      credito: cr,
      totalEntered,
      change,
      missing,
      isCovered: totalSale >= 0 && Math.round(totalEntered * 100) >= Math.round(totalSale * 100),
    };
  }, [activeMethods, paymentValues, calculatedTotals.total]);

  // Sincronizar monto por defecto cuando cambia el total y solo hay 1 método activo
  const syncSingleActivePayment = (newTotal: number) => {
    const activeKeys = (Object.keys(activeMethods) as Array<keyof typeof activeMethods>).filter(
      (k) => activeMethods[k]
    );
    if (activeKeys.length === 1) {
      const key = activeKeys[0];
      setPaymentValues((prev) => ({
        ...prev,
        [key]: newTotal > 0 ? newTotal.toFixed(2) : "",
      }));
    }
  };

  // ==========================================
  // MANEJADORES DEL CARRITO
  // ==========================================
  const handleAddProductToCart = (prod: InventoryProduct) => {
    setCartItems((prev) => {
      const existingIndex = prev.findIndex((i) => i.productId === prod.id);
      let updated: CartLineItem[];
      if (existingIndex >= 0) {
        updated = prev.map((item, idx) =>
          idx === existingIndex ? { ...item, quantity: item.quantity + 1 } : item
        );
      } else {
        const newItem: CartLineItem = {
          id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          productId: prod.id,
          sku: prod.sku,
          name: prod.name,
          description: "",
          unit: prod.unit || "unidad",
          quantity: 1,
          unitPrice: prod.salePrice,
          unitPriceWithTax: inclusiveUnitPrice(prod.salePrice, prod.salePriceConIva, prod.ivaRate ?? 15),
          ivaRate: prod.ivaRate ?? 15,
          discountType: "percentage",
          discountInput: 0,
          serialNumbers: [],
        };
        updated = [...prev, newItem];
      }
      return updated;
    });
    setProductSearch("");
    setShowProductDropdown(false);
  };

  const handleUpdateCartItem = (index: number, updates: Partial<CartLineItem>) => {
    setCartItems((prev) => prev.map((it, idx) => (idx === index ? { ...it, ...updates } : it)));
  };

  const handleRemoveCartItem = (index: number) => {
    setCartItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const openItemDiscountModal = (index: number) => {
    const item = cartItems[index];
    if (!item) return;
    setEditingDiscountIndex(index);
    setItemModalDiscType(item.discountType || "percentage");
    setItemModalDiscValue(item.discountInput ? String(item.discountInput) : "");
  };

  const applyItemDiscountModal = () => {
    if (editingDiscountIndex === null) return;
    const entered = Math.max(0, parseFloat(itemModalDiscValue) || 0);
    const numVal = itemModalDiscType === "percentage" ? Math.min(100, entered) : entered;
    handleUpdateCartItem(editingDiscountIndex, {
      discountType: itemModalDiscType,
      discountInput: itemModalDiscType === "no_iva" ? 100 : numVal,
    });
    setEditingDiscountIndex(null);
  };

  // ==========================================
  // MANEJADORES DE MULTIPAGO
  // ==========================================
  const togglePaymentMethod = (method: keyof typeof activeMethods) => {
    if (method === "credito" && isConsumidorFinal) {
      showWarning(
        "Crédito Requiere Cliente Identificado",
        "No se puede otorgar crédito directo a Consumidor Final. Selecciona un cliente con RUC o Cédula."
      );
      return;
    }

    const willBeActive = !activeMethods[method];
    const nextActive = { ...activeMethods, [method]: willBeActive };

    setActiveMethods(nextActive);

    if (willBeActive) {
      // Calcular cuánto falta por cubrir con los otros métodos activos
      const otherSum = (Object.keys(nextActive) as Array<keyof typeof activeMethods>)
        .filter((k) => k !== method && nextActive[k])
        .reduce((acc, k) => acc + (parseFloat(paymentValues[k]) || 0), 0);
      const remaining = Math.max(0, calculatedTotals.total - otherSum);
      setPaymentValues((prev) => ({
        ...prev,
        [method]: remaining > 0 ? remaining.toFixed(2) : "",
      }));

      if (method === "credito") {
        setShowCreditModal(true);
      }
    } else {
      setPaymentValues((prev) => ({
        ...prev,
        [method]: "",
      }));
    }
  };

  // Actualizar automáticamente el monto si solo hay 1 método activo y su valor está vacío o desincronizado
  React.useEffect(() => {
    syncSingleActivePayment(calculatedTotals.total);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calculatedTotals.total]);

  // ==========================================
  // CREACIÓN RÁPIDA DE CLIENTE Y PRODUCTO
  // ==========================================
  const handleLookupClientSri = async () => {
    const clean = limpiarIdentificacion(newClientRuc);
    setNewClientRuc(clean);
    if (clean.length < 10) {
      showWarning("Identificación incompleta", "Ingresa al menos 10 dígitos para consultar en el SRI.");
      return;
    }
    setIsLookingUpSri(true);
    try {
      const existingClient = clients.find((c) => limpiarIdentificacion(c.identificationNumber) === clean);
      const existingSupplier = suppliers.find((s) => limpiarIdentificacion(s.ruc) === clean);

      if (existingClient) {
        setNewClientName(existingClient.businessName);
        setNewClientTradeName(existingClient.tradeName || "");
        setNewClientLegalRep(existingClient.legalRepresentative || "");
        setNewClientAddress(existingClient.address);
        setNewClientEmail(limpiarEmailSri(existingClient.email));
        setNewClientPhone(existingClient.phone);
        setNewClientType(clean.length === 13 ? "RUC" : "CEDULA");
        showSuccess("Cliente ya registrado", `Contribuyente localizado en base local: ${existingClient.businessName}`);
        return;
      }

      if (existingSupplier) {
        setNewClientName(existingSupplier.razonSocial);
        setNewClientTradeName(existingSupplier.nombreComercial || "");
        setNewClientAddress(existingSupplier.address || "Quito, Ecuador");
        setNewClientEmail(limpiarEmailSri(existingSupplier.email || ""));
        setNewClientPhone(existingSupplier.phone || "");
        setNewClientType(clean.length === 13 ? "RUC" : "CEDULA");
      }

      const d = await consultarRucSri(clean);
      const cleanDoc = limpiarIdentificacion(d.ruc || clean);
      setNewClientRuc(cleanDoc);
      setNewClientType(cleanDoc.length === 13 ? "RUC" : "CEDULA");
      setNewClientName(limpiarTextoSri(d.razonSocial || d.name).toUpperCase());
      setNewClientTradeName(limpiarTextoSri(d.nombreComercial || d.razonSocial || d.name).toUpperCase());
      if (d.representanteLegal) {
        setNewClientLegalRep(limpiarTextoSri(d.representanteLegal).toUpperCase());
      }
      if (d.direccion) {
        setNewClientAddress(limpiarTextoSri(d.direccion));
      }
      const locParts = [d.parroquia, d.ciudad, d.provincia].filter(Boolean);
      if (locParts.length > 0) {
        setNewClientSector(locParts.join(" - "));
      }
      setNewClientSriMeta({
        tipoContribuyente: d.tipoContribuyente || "general",
        obligadoContabilidad: Boolean(d.obligadoContabilidad),
        agenteRetencion: Boolean(d.agenteRetencion),
        actividadEconomica: d.actividadEconomica || "",
        sriValidated: true,
      });
      showSuccess(
        "Datos Extraídos del SRI",
        `${d.razonSocial || d.name}${d.rucEstado ? ` (${d.rucEstado})` : ""}`
      );
    } catch (err: any) {
      showError("Error de Consulta SRI", err?.message || "No se pudo consultar el catastro SRI.");
    } finally {
      setIsLookingUpSri(false);
    }
  };

  const handleSaveQuickClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreateClient) {
      showError("Acceso restringido", "Necesitas el permiso Crear clientes desde Ventas.");
      return;
    }
    const cleanRuc = limpiarIdentificacion(newClientRuc);
    const cleanName = limpiarTextoSri(newClientName).toUpperCase();
    const cleanEmail = limpiarEmailSri(newClientEmail);

    if (!cleanName || !cleanRuc) {
      showError("Campos Requeridos", "Ingresa nombre/razón social y RUC/Cédula.");
      return;
    }

    const docType: "RUC" | "CEDULA" | "PASAPORTE" =
      cleanRuc.length === 13 ? "RUC" : cleanRuc.length === 10 ? "CEDULA" : newClientType;

    if (docType !== "PASAPORTE" && !validarIdentificacionEcuador(cleanRuc, undefined, newClientSriMeta.sriValidated)) {
      showError(
        "Identificación Inválida",
        `El número ${cleanRuc} no supera la validación tributaria del SRI.`
      );
      return;
    }

    // Si ya existe en base local, seleccionarlo directamente
    const duplicate = clients.find((c) => limpiarIdentificacion(c.identificationNumber) === cleanRuc);
    if (duplicate) {
      setIsConsumidorFinal(false);
      setSelectedClientId(duplicate.id);
      setShowNewClientModal(false);
      showSuccess("Cliente Existente Seleccionado", `${duplicate.businessName} asignado a la venta.`);
      return;
    }

    try {
      const created = await addClient({
        identificationType: docType,
        identificationNumber: cleanRuc,
        businessName: cleanName,
        tradeName: limpiarTextoSri(newClientTradeName || cleanName).toUpperCase(),
        legalRepresentative: limpiarTextoSri(newClientLegalRep) || undefined,
        email: cleanEmail || "facturacion@cliente.ec",
        phone: newClientPhone.trim() || "0999999999",
        address: limpiarTextoSri(newClientAddress) || "Quito, Ecuador",
        sector: limpiarTextoSri(newClientSector) || undefined,
        tipoContribuyente: newClientSriMeta.tipoContribuyente || "general",
        obligadoContabilidad: Boolean(newClientSriMeta.obligadoContabilidad),
        agenteRetencion: Boolean(newClientSriMeta.agenteRetencion),
        actividadEconomica: newClientSriMeta.actividadEconomica || undefined,
        sriValidated: Boolean(newClientSriMeta.sriValidated),
        requiresSriBilling: true,
        status: "activo",
        totalActiveServices: 0,
        currentBalance: 0,
      });
      setIsConsumidorFinal(false);
      setSelectedClientId(created.id);
      setShowNewClientModal(false);
      setNewClientName("");
      setNewClientTradeName("");
      setNewClientLegalRep("");
      setNewClientRuc("");
      setNewClientEmail("");
      setNewClientPhone("");
      setNewClientSector("");
      setNewClientSriMeta({});
      showSuccess("Cliente Registrado", `${created.businessName} seleccionado para la venta.`);
    } catch (error: any) {
      showError("No se pudo crear el cliente", error?.message || "Revisa los datos e inténtalo nuevamente.");
    }
  };

  const handleSaveQuickProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (quickProductPending.current) return;
    if (!(quickProdType === "producto" ? canCreateQuickProduct : canCreateQuickService)) {
      showError("Acceso restringido", "No tienes permiso para crear este tipo de artículo.");
      return;
    }
    if (!quickProdName.trim() || !quickProdPrice) {
      showError("Datos incompletos", "Ingresa el nombre y el precio unitario del producto.");
      return;
    }
    const category = quickProductCategories.find(category => category.id === quickProdCategoryId);
    if (quickProdCategoryId && !category) {
      showError("Categoría incompatible", "Selecciona una categoría correspondiente al tipo de artículo.");
      return;
    }
    const tracksStock = quickProdType === "producto" && quickProdTracksStock;
    const priceNum = Number(quickProdPrice);
    const costNum = quickProdCost.trim() ? Number(quickProdCost) : 0;
    const stockNum = tracksStock ? Number(quickProdStock) : 0;
    if (!Number.isFinite(priceNum) || priceNum <= 0 || !Number.isFinite(costNum) || costNum < 0 || !Number.isInteger(stockNum) || stockNum < 0) {
      showError("Valores inválidos", "Ingresa un precio mayor que cero, un costo no negativo y existencias en unidades enteras.");
      return;
    }
    if (tracksStock && stockNum > 0 && !inventoryWarehouses.some(warehouse => warehouse.id === warehouseId && warehouse.status === "activo")) {
      showError("Bodega requerida", "Selecciona una bodega activa para registrar el stock inicial.");
      return;
    }
    quickProductPending.current = true;
    setIsCreatingProduct(true);
    try {
      const skuCode =
        quickProdSku.trim().toUpperCase() ||
        `${quickProdType === "servicio" ? "SRV" : "PRD"}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

      const createdProd = await addInventoryProduct({
        sku: skuCode,
        name: quickProdName.trim(),
        description: "Creado desde Venta Administrativa",
        categoryId: category?.id || "",
        categoryName: category?.name || "",
        type: quickProdType,
        unit: quickProdType === "servicio" ? "servicio" : "unidad",
        baseCost: costNum,
        salePrice: priceNum,
        salePriceConIva: priceNum * (1 + quickProdIva / 100),
        taxMode: "EXCLUIDO",
        ivaRate: quickProdIva,
        minStock: tracksStock ? 2 : 0,
        tracksStock,
        stock: stockNum,
        stockByWarehouse: tracksStock && stockNum > 0 ? { [warehouseId]: stockNum } : {},
        ...(tracksStock && warehouseId ? { defaultWarehouseId: warehouseId } : {}),
        status: "activo",
      });

      handleAddProductToCart(createdProd);
      setShowQuickProductModal(false);
      setQuickProdName("");
      setQuickProdSku("");
      setQuickProdPrice("");
      setQuickProdCost("");
      setQuickProdStock("0");
      setQuickProdCategoryId("");
      setQuickProdType(canCreateQuickProduct ? "producto" : "servicio");
      setQuickProdTracksStock(canCreateQuickProduct);
      setQuickProdIva(15);
      showSuccess(quickProdType === "servicio" ? "Servicio creado y añadido" : "Producto creado y añadido", `${createdProd.name} se guardó en el catálogo y se agregó al carrito.`);
    } catch (err: any) {
      showError("No se pudo crear el artículo", err?.message || "No se pudo crear el producto o servicio.");
    } finally {
      quickProductPending.current = false;
      setIsCreatingProduct(false);
    }
  };

  // ==========================================
  // VALIDACIÓN ADMINISTRATIVA Y TRIBUTARIA (saleValidation)
  // ==========================================
  const validateBeforeSubmit = (mode: "emit" | "draft"): boolean => {
    if (!selectedClient) {
      setValidationDialog({
        isOpen: true,
        title: "Falta Seleccionar el Cliente",
        message:
          "Debes asignar un cliente registrado o seleccionar 'Consumidor Final' antes de procesar la venta.",
        actionLabel: "Ingresar Cliente",
        targetSection: "client",
      });
      return false;
    }

    if (calculatedTotals.items.length === 0) {
      setValidationDialog({
        isOpen: true,
        title: "Carrito de Venta Vacío",
        message:
          "Agrega al menos un producto o servicio a la tabla de detalle para continuar.",
        actionLabel: "Agregar Producto",
        targetSection: "products",
      });
      return false;
    }

    if (paymentSummary.transferencia > 0 && transferenciaFecha &&
      (!validDate(transferenciaFecha) || transferenciaFecha > maxPaymentDateAllowed())) {
      showError("Revisa la fecha del pago", "Ingresa una fecha de transferencia válida que no supere la ventana bancaria (7 días).");
      return false;
    }

    if (mode === "draft") {
      return true;
    }

    const cleanSelectedRuc = limpiarIdentificacion(selectedClient.identificationNumber);

    // Regla SRI Ecuador: Consumidor Final > $50 SOLO bloquea en Factura Electrónica
    if (
      documentType === "factura" &&
      (isConsumidorFinal || cleanSelectedRuc === "9999999999999") &&
      calculatedTotals.total > 50
    ) {
      setValidationDialog({
        isOpen: true,
        title: "Restricción Tributaria SRI ($50.00)",
        message:
          "Por normativa del SRI Ecuador, las Facturas Electrónicas mayores a $50.00 USD no pueden emitirse a CONSUMIDOR FINAL. Identifica al cliente con RUC/Cédula o registra el comprobante como Nota de Venta (Recibo).",
        actionLabel: "Cambiar a Nota de Venta",
        targetSection: "switch_nota_venta",
      });
      return false;
    }

    // Validar identificación limpia en Factura Electrónica SRI
    if (
      documentType === "factura" &&
      !isConsumidorFinal &&
      cleanSelectedRuc !== "9999999999999" &&
      selectedClient.identificationType !== "PASAPORTE"
    ) {
      const isValidId = validarIdentificacionEcuador(
        cleanSelectedRuc,
        undefined,
        selectedClient.sriValidated
      );
      if (!isValidId) {
        setValidationDialog({
          isOpen: true,
          title: "RUC / Cédula del Cliente Inválido",
          message: `La identificación "${cleanSelectedRuc}" del cliente ${selectedClient.businessName} no cumple el formato de 10 o 13 dígitos requerido por el SRI. Verifica el número o cambia a Nota de Venta.`,
          actionLabel: "Cambiar Cliente",
          targetSection: "client",
        });
        return false;
      }
    }

    // Validar que se haya seleccionado al menos una forma de pago
    const hasAnyPaymentMethod = Object.values(activeMethods).some(Boolean);
    if (!hasAnyPaymentMethod) {
      setValidationDialog({
        isOpen: true,
        title: "Selecciona una Forma de Pago",
        message:
          "Debes seleccionar al menos una forma de pago (Efectivo, Transferencia, Tarjeta o Crédito) para emitir la venta.",
        actionLabel: "Seleccionar Forma de Pago",
        targetSection: "payment",
      });
      return false;
    }

    // Validar que el pago cubra el total
    if (paymentSummary.credito > 0 && (!validDate(creditDueDate) || creditDueDate < issueDate)) {
      showError("Revisa el vencimiento", "La fecha de vencimiento debe ser válida y no anterior a la emisión de la nota.");
      return false;
    }
    if (!paymentSummary.isCovered) {
      setValidationDialog({
        isOpen: true,
        title: "Monto de Pago Incompleto",
        message: `El monto cubierto ($${paymentSummary.totalEntered.toFixed(
          2
        )}) es menor al total de la venta ($${calculatedTotals.total.toFixed(
          2
        )}). Falta cubrir $${paymentSummary.missing.toFixed(2)}.`,
        actionLabel: "Completar Pago",
        targetSection: "payment",
      });
      return false;
    }

    // Validar que el vuelto no supere al efectivo recibido
    if (paymentSummary.change > 0 && paymentSummary.change > paymentSummary.efectivo) {
      setValidationDialog({
        isOpen: true,
        title: "Monto en Transferencia / Tarjeta Excede el Total",
        message:
          "Los pagos por Transferencia, Tarjeta o Crédito no pueden superar el valor total de la venta para generar vuelto en efectivo.",
        actionLabel: "Corregir Forma de Pago",
        targetSection: "payment",
      });
      return false;
    }

    return true;
  };

  const handleRequestAction = (mode: "emit" | "draft") => {
    if (!validateBeforeSubmit(mode)) return;

    if (mode === "draft") {
      setConfirmDialog({
        isOpen: true,
        mode: "draft",
        title: "Guardar Borrador",
        message:
          "¿Deseas guardar este comprobante como BORRADOR? No consumirá secuencial ni descontará stock de bodega hasta su emisión definitiva.",
      });
    } else if (documentType === "nota_venta") {
      setConfirmDialog({
        isOpen: true,
        mode: "emit",
        title: "Confirmar Registro de Nota de Venta",
        message: `Se registrará la nota por $${calculatedTotals.total.toFixed(2)}. Cobro inicial: $${Math.max(0, paymentSummary.efectivo + paymentSummary.transferencia + paymentSummary.tarjeta - paymentSummary.change).toFixed(2)}. Deuda pendiente: $${paymentSummary.credito.toFixed(2)}. Los anticipos se aplican después desde «Cobrar / aplicar anticipo».`,
      });
    } else {
      setConfirmDialog({
        isOpen: true,
        mode: "emit",
        title: "Confirmar Emisión Electrónica SRI",
        message:
          "Se firmará digitalmente con tu certificado XAdES-BES y se enviará la FACTURA ELECTRÓNICA al SRI de forma oficial. Esta acción no se puede deshacer y tiene validez tributaria.",
      });
    }
  };

  // ==========================================
  // EJECUCIÓN DE EMISIÓN (FACTURA SRI / NOTA DE VENTA / BORRADOR)
  // ==========================================
  const executeConfirmedAction = async () => {
    if (!confirmDialog || !selectedClient) return;
    const mode = confirmDialog.mode;
    setConfirmDialog(null);

    if (mode === "void" && emittedInvoice) {
      await updateInvoiceStatus(emittedInvoice.id, "anulada");
      setEmittedInvoice({ ...emittedInvoice, status: "anulada" });
      showSuccess(
        "Comprobante Anulado",
        `El documento ${emittedInvoice.documentNumber} fue anulado y el stock se reintegró al Kardex.`
      );
      return;
    }

    setIsProcessing(true);
    setSriLogs([]);

    const pushLog = (msg: string) => {
      const ts = new Date().toLocaleTimeString("es-EC", { hour12: false });
      setSriLogs((prev) => [...prev, `[${ts}] ${msg}`]);
    };

    try {
      const wh =
        inventoryWarehouses.find((w) => w.id === warehouseId) || inventoryWarehouses[0];

      // Sanitización estricta de espacios en RUC/Cédula, Email, Nombre y Dirección del receptor
      const cleanClientRuc = isConsumidorFinal
        ? "9999999999999"
        : limpiarIdentificacion(selectedClient.identificationNumber);
      const cleanClientEmail = limpiarEmailSri(selectedClient.email);
      const cleanClientName = limpiarTextoSri(selectedClient.businessName) || "CONSUMIDOR FINAL";
      const cleanClientAddress = limpiarTextoSri(selectedClient.address || "Ecuador") || "Ecuador";

      // Auto-reparación en base de datos si el cliente tenía espacios guardados previamente
      if (
        !isConsumidorFinal &&
        selectedClient.id &&
        selectedClient.id !== "cf-9999999999999" &&
        (selectedClient.identificationNumber !== cleanClientRuc ||
          selectedClient.email !== cleanClientEmail)
      ) {
        updateClient(selectedClient.id, {
          identificationNumber: cleanClientRuc,
          email: cleanClientEmail,
        }).catch(() => {});
      }

      // Determinar método principal de pago para compatibilidad con SriInvoice
      let primaryMethod: SriInvoice["paymentMethod"] = "efectivo";
      if (activeMethods.transferencia && paymentSummary.transferencia >= paymentSummary.efectivo) {
        primaryMethod = "transferencia";
      } else if (activeMethods.tarjeta && paymentSummary.tarjeta >= paymentSummary.efectivo) {
        primaryMethod = "tarjeta";
      } else if (activeMethods.credito && paymentSummary.credito > 0) {
        primaryMethod = "credito";
      }

      const sriPaymentCode =
        primaryMethod === "efectivo" ? "01" : primaryMethod === "tarjeta" ? "19" : "20";

      const tipoIdentificacion = isConsumidorFinal || cleanClientRuc === "9999999999999"
        ? "07"
        : cleanClientRuc.length === 13
        ? "04"
        : cleanClientRuc.length === 10
        ? "05"
        : "06";

      if (mode === "draft") {
        const draftInvoice = await createInvoice({
          documentType,
          date: issueDate,
          administrativePeriod: administrativePeriod || undefined,
          time: new Date().toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" }),
          clientId: selectedClient.id,
          clientName: cleanClientName,
          clientRuc: cleanClientRuc,
          clientEmail: cleanClientEmail,
          clientPhone: selectedClient.phone,
          clientAddress: cleanClientAddress,
          tipoIdentificacion,
          items: calculatedTotals.items,
          subtotal15: calculatedTotals.subtotal15,
          subtotal0: calculatedTotals.subtotal0,
          subtotalNoObjeto: 0,
          subtotalExento: 0,
          discountTotal: calculatedTotals.discountTotal,
          ivaTotal: calculatedTotals.ivaTotal,
          total: calculatedTotals.total,
          paymentMethod: primaryMethod,
          paymentsBreakdown: {
            efectivo: Math.min(calculatedTotals.total, paymentSummary.efectivo),
            transferencia: paymentSummary.transferencia,
            tarjeta: paymentSummary.tarjeta,
            credito: paymentSummary.credito,
          },
          transferenciaRef: transferenciaRef.trim() || undefined,
          transferenciaFecha: paymentSummary.transferencia > 0 ? transferenciaFecha || undefined : undefined,
          tarjetaRef: tarjetaRef.trim() || undefined,
          bankAccountId: selectedBankAccountId || undefined,
          creditDueDate: activeMethods.credito ? creditDueDate : undefined,
          creditNotes: activeMethods.credito ? creditNotes.trim() || undefined : undefined,
          orderNumber: orderNumber.trim() || undefined,
          sriPaymentCode,
          paymentTermDays: activeMethods.credito ? paymentTermDays : 0,
          status: "borrador",
          warehouseId: wh ? wh.id : warehouseId,
          warehouseName: wh ? wh.name : "Bodega Central",
          notes: notes.trim() || undefined,
        });

        if (typeof window !== "undefined") {
          localStorage.removeItem(SALE_DRAFT_STORAGE_KEY);
        }
        setRestoredDraftInfo(null);
        setLastSavedTime(null);
        setIsProcessing(false);
        showSuccess("Borrador Guardado", `Comprobante guardado como ${draftInvoice.documentNumber}.`);
        onBack();
        return;
      }

      if (documentType === "nota_venta") {
        // FLUJO RÁPIDO: NOTA DE VENTA (RECIBO INTERNO)
        const nota = await createInvoice({
          documentType: "nota_venta",
          saleChannel: "mostrador",
          establishment: selectedEstablecimiento,
          date: issueDate,
          administrativePeriod: administrativePeriod || undefined,
          time: new Date().toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" }),
          clientId: selectedClient.id,
          clientName: cleanClientName,
          clientRuc: cleanClientRuc,
          clientEmail: cleanClientEmail,
          clientPhone: selectedClient.phone,
          clientAddress: cleanClientAddress,
          tipoIdentificacion,
          items: calculatedTotals.items,
          subtotal15: calculatedTotals.subtotal15,
          subtotal0: calculatedTotals.subtotal0,
          subtotalNoObjeto: 0,
          subtotalExento: 0,
          discountTotal: calculatedTotals.discountTotal,
          ivaTotal: calculatedTotals.ivaTotal,
          total: calculatedTotals.total,
          paymentMethod: primaryMethod,
          paymentsBreakdown: {
            efectivo: Math.max(0, paymentSummary.efectivo - paymentSummary.change),
            transferencia: paymentSummary.transferencia,
            tarjeta: paymentSummary.tarjeta,
            credito: paymentSummary.credito,
          },
          transferenciaRef: transferenciaRef.trim() || undefined,
          transferenciaFecha: paymentSummary.transferencia > 0 ? transferenciaFecha || undefined : undefined,
          tarjetaRef: tarjetaRef.trim() || undefined,
          bankAccountId: selectedBankAccountId || undefined,
          creditDueDate: activeMethods.credito ? creditDueDate : undefined,
          creditNotes: activeMethods.credito ? creditNotes.trim() || undefined : undefined,
          orderNumber: orderNumber.trim() || undefined,
          sriPaymentCode,
          paymentTermDays: activeMethods.credito ? paymentTermDays : 0,
          status: "registrado",
          warehouseId: wh ? wh.id : warehouseId,
          warehouseName: wh ? wh.name : "Bodega Central",
          notes: [administrativePeriod ? `Período administrativo: ${administrativePeriod.slice(5, 7)}/${administrativePeriod.slice(0, 4)}` : "", notes.trim()].filter(Boolean).join(". ") || undefined,
        });

        if (typeof window !== "undefined") {
          localStorage.removeItem(SALE_DRAFT_STORAGE_KEY);
        }
        setRestoredDraftInfo(null);
        setLastSavedTime(null);
        setIsProcessing(false);
        setEmittedInvoice(nota);
        setCurrentStep(2);
        showSuccess(
          "Nota de Venta Registrada",
          `Recibo No. ${nota.documentNumber} registrado con éxito.`
        );
        return;
      }

      throw new Error("Para emitir una factura electrónica, convierte una nota registrada en Facturación SRI.");
    } catch (err: any) {
      pushLog(`ERROR: ${err?.message || "Fallo en proceso de emisión"}`);
      showError("Error al Procesar Venta", err?.message || "Revisa los datos del comprobante.");
      setIsProcessing(false);
    }
  };

  // ==========================================
  // REINICIAR PARA NUEVA VENTA (DESDE PASO 2)
  // ==========================================
  const handleStartNewSale = () => {
    setCurrentStep(1);
    setEmittedInvoice(null);
    setCartItems([]);
    setSelectedClientId("");
    setIsConsumidorFinal(false);
    setGlobalDiscountType("none");
    setGlobalDiscountValue(0);
    setOrderNumber("");
    setNotes("");
    setTransferenciaRef("");
    setTransferenciaFecha("");
    setTarjetaRef("");
    setSriLogs([]);
    setActiveMethods({
      efectivo: true,
      transferencia: false,
      tarjeta: false,
      credito: false,
    });
    setPaymentValues({
      efectivo: "",
      transferencia: "",
      tarjeta: "",
      credito: "",
    });
  };

  // ==========================================
  // ACCIONES PASO 2 (XML, WHATSAPP, CORREO, IMPRESIÓN)
  // ==========================================
  const handleDownloadEmittedXml = async () => {
    if (!emittedInvoice || emittedInvoice.documentType === "nota_venta") return;
    try {
      await downloadAuthorizedFiscalXml("factura", emittedInvoice.id, emittedInvoice.documentNumber);
      showSuccess("XML Descargado", `Archivo SRI-FACTURA-${emittedInvoice.documentNumber}.xml guardado.`);
    } catch (e: any) {
      showError("Error XML", e?.message || "No se pudo descargar el XML.");
    }
  };

  const handleShareWhatsApp = () => {
    if (!emittedInvoice) return;
    const isNota = emittedInvoice.documentType === "nota_venta";
    const docTitle = isNota ? "Nota de Venta" : "Factura Electrónica";
    const phoneClean = (emittedInvoice.clientPhone || "").replace(/\D/g, "");
    const ecPhone =
      phoneClean.startsWith("0") && phoneClean.length === 10
        ? `593${phoneClean.slice(1)}`
        : phoneClean;

    const text = [
      `Hola *${emittedInvoice.clientName}*,`,
      `Te enviamos el detalle de tu *${docTitle} No. ${emittedInvoice.documentNumber}* emitida por *${sriCompanyConfig.razonSocial}*:`,
      ``,
      `• *Fecha:* ${emittedInvoice.date}`,
      `• *Total:* $${emittedInvoice.total.toFixed(2)} USD`,
      !isNota && emittedInvoice.claveAcceso
        ? `• *Clave de Acceso SRI:* ${emittedInvoice.claveAcceso}`
        : `• *Estado:* Registrado`,
      ``,
      `¡Gracias por tu preferencia!`,
    ].join("\n");

    const url = ecPhone
      ? `https://wa.me/${ecPhone}?text=${encodeURIComponent(text)}`
      : `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleResendEmail = async (targetEmail?: string) => {
    if (!emittedInvoice) return;
    const recipient = targetEmail || emittedInvoice.clientEmail;
    if (!recipient) { showError("Destinatario requerido", "Indica el correo del destinatario."); return; }
    const key = `INNTEL_PENDING_EMAIL_${emittedInvoice.id}_${recipient}`;
    let operationId = sessionStorage.getItem(key);
    if (!operationId) { operationId = crypto.randomUUID(); sessionStorage.setItem(key, operationId); }
    setEmailStatus("sending");
    setIsSendingCustomEmail(!!targetEmail);
    try {
      await api("/api/messages/email", { invoiceId: emittedInvoice.id, recipient, operationId });
      sessionStorage.removeItem(key);
      setEmailStatus("sent");
      setCustomCopyEmail("");
      showSuccess("Aceptado para envío", "El proveedor confirmó la recepción de la solicitud. Esto no confirma la entrega al destinatario.");
    } catch (error) {
      setEmailStatus("idle");
      showError("Envío sin confirmar", error instanceof Error ? error.message : "El proveedor no confirmó el envío.");
    } finally { setIsSendingCustomEmail(false); }
  };

  // ==========================================
  // RENDERIZADO PASO 2: DETALLE DE VENTA E IMPRESIÓN
  // ==========================================
  if (currentStep === 2 && emittedInvoice) {
    const isNota = emittedInvoice.documentType === "nota_venta";
    const isVoided = emittedInvoice.status === "anulada";

    return (
      <div className="space-y-5 animate-in fade-in duration-200">
        {/* Barra Superior de Comprobante Emitido */}
        <div className="bg-white rounded-xl border border-slate-200/90 shadow-2xs p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Badge className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 text-white text-xs font-bold">
                {isNota ? <Receipt className="w-3.5 h-3.5 text-emerald-400" /> : <Zap className="w-3.5 h-3.5 text-amber-400" />}
                <span>Tipo de Documento: {isNota ? "Nota de Venta" : "Factura Electrónica"}</span>
              </Badge>

              <Badge className="text-sm font-mono font-black text-slate-900 bg-slate-100 px-3 py-1 rounded-md border border-slate-200">
                CÓDIGO: {emittedInvoice.documentNumber}
              </Badge>

              {!isNota && emittedInvoice.claveAcceso && (
                <div className="flex items-center gap-1.5 bg-blue-50/70 border border-blue-200 px-2.5 py-1 rounded-md">
                  <span className="text-[10px] font-bold text-slate-500 uppercase">Clave SRI:</span>
                  <span className="text-[11px] font-mono font-semibold text-slate-800 max-w-[200px] truncate">
                    {emittedInvoice.claveAcceso}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(emittedInvoice.claveAcceso);
                      setCopiedAccessKey(true);
                      setTimeout(() => setCopiedAccessKey(false), 2000);
                    }}
                    className="p-0.5 text-blue-600 hover:text-blue-800 cursor-pointer"
                    title="Copiar Clave de Acceso"
                  >
                    {copiedAccessKey ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              )}
            </div>

            {/* Botones de Acción Rápida Paso 2 */}
            <div className="flex flex-wrap items-center gap-2">
              {!isNota && (
                <button
                  type="button"
                  onClick={handleDownloadEmittedXml}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer"
                >
                  <FileCode2 className="w-3.5 h-3.5 text-[#004ac6]" />
                  <span>XML</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setRideModalFormat("ride");
                  setIsRideModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-rose-600" />
                <span>{isNota ? "PDF (A4)" : "PDF / RIDE"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRideModalFormat("ticket");
                  setIsRideModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5 text-slate-700" />
                <span>Imprimir / Ticket 80mm</span>
              </button>

              <button
                type="button"
                onClick={handleShareWhatsApp}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-2xs transition cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>WhatsApp</span>
              </button>

              {isNota && emittedInvoice.sriStatus !== "facturada" && (
                <button
                  type="button"
                  onClick={() => setIsConvertSriOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] text-white text-xs font-bold shadow-2xs transition cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Pasar a Factura Electrónica SRI</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleStartNewSale}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-2xs transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nueva Nota de Venta</span>
              </button>

              <BackButton type="button" onClick={onBack} label="Volver al historial de ventas" />
            </div>
          </div>
        </div>

        {/* Tarjeta Principal del Documento Registrado */}
        <div className="bg-white rounded-xl border border-slate-200/90 shadow-2xs p-6 space-y-6">
          {/* Cabecera Cliente y Estado */}
          <div className="flex flex-col md:flex-row justify-between gap-4 border-b border-slate-200 pb-5">
            <div className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Datos del Cliente
              </span>
              <h2 className="ui-emphasis text-lg font-black text-slate-900">
                {emittedInvoice.clientName}
              </h2>
              <p className="text-xs font-mono text-slate-600">
                <strong>RUC / C.I.:</strong> {emittedInvoice.clientRuc}
              </p>
              <p className="text-xs text-slate-600">
                <strong>Dirección:</strong> {emittedInvoice.clientAddress || "Ecuador"}
              </p>
              {emittedInvoice.clientEmail && (
                <p className="text-xs text-slate-600">
                  <strong>Email:</strong> {emittedInvoice.clientEmail}
                </p>
              )}
            </div>

            <div className="flex flex-col md:items-end justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-500">
                  Fecha: <strong className="text-slate-900">{emittedInvoice.date}</strong>
                </span>
                <Badge
                  className={`px-2.5 py-1 rounded-md text-xs font-black uppercase border ${
                    isVoided
                      ? "bg-rose-50 text-rose-700 border-rose-300"
                      : "bg-emerald-50 text-emerald-700 border-emerald-300"
                  }`}
                >
                  {isVoided ? "ANULADO" : isNota ? "REGISTRADO" : "AUTORIZADO SRI"}
                </Badge>
              </div>

              {!isVoided && (
                <button
                  type="button"
                  onClick={() =>
                    setConfirmDialog({
                      isOpen: true,
                      mode: "void",
                      title: isNota ? "Anular Nota de Venta" : "Anular Comprobante",
                      message: `¿Estás seguro de anular el documento ${emittedInvoice.documentNumber}? Se revertirá la salida de mercadería en el Kardex.`,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-rose-200 bg-rose-50/60 hover:bg-rose-100 text-rose-700 text-xs font-bold transition cursor-pointer"
                >
                  <Ban className="w-3.5 h-3.5" />
                  <span>{isNota ? "Anular Nota de Venta" : "Anular Documento"}</span>
                </button>
              )}
            </div>
          </div>

          {/* Tabla de Productos Facturados */}
          <div className="rounded-lg border border-slate-200 overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-900 text-white text-[11px] font-bold uppercase">
                  <th className="py-2.5 px-3 text-center w-20">Cantidad</th>
                  <th className="py-2.5 px-3">Producto / Descripción</th>
                  <th className="py-2.5 px-3 text-right">Precio U.</th>
                  <th className="py-2.5 px-3 text-right">Descuento</th>
                  <th className="py-2.5 px-3 text-center">IVA</th>
                  <th className="py-2.5 px-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {emittedInvoice.items.map((it, idx) => (
                  <tr key={it.id || idx} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-900">
                      {it.quantity}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-bold text-slate-900">{it.name}</div>
                      <div className="text-[10px] font-mono text-slate-400">SKU: {it.sku}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                      ${it.unitPrice.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-rose-600">
                      {it.discount > 0 ? `-$${it.discount.toFixed(2)}` : "$0.00"}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono text-slate-600">
                      {it.ivaRate}%
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                      ${it.subtotal.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Sección Inferior: Pagos, Correo y Totales */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-4">
              {/* Formas de Pago */}
              {emittedCharge && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 p-4 text-xs">
                <div>
                  <p className="font-semibold">Deuda actual de esta nota: ${money(chargeBalance(emittedCharge)).toFixed(2)}</p>
                  <p className="mt-1">Abonos confirmados: ${(emittedCharge.paidAmount || 0).toFixed(2)}</p>
                  {canViewClientCredit && <p className="mt-1">Saldo a favor disponible: ${availableClientCredit(clientAdvances, emittedCharge.clientId).total.toFixed(2)}</p>}
                  {emittedCharge.payments?.some(payment => payment.status !== "reversed") && <details className="mt-2">
                    <summary className="cursor-pointer font-semibold text-[#004ac6]">Ver abonos de esta nota</summary>
                    <ul className="mt-1 space-y-1">{emittedCharge.payments.filter(payment => payment.status !== "reversed").map(payment => <li key={payment.id}>{payment.date} · {payment.advanceId ? "Anticipo aplicado" : payment.method} · <strong>${payment.amount.toFixed(2)}</strong></li>)}</ul>
                  </details>}
                </div>
                {chargeBalance(emittedCharge) > 0 && canUser(currentUser, "finanzas", "canRegisterReceipts") && <button type="button" onClick={() => setShowChargePayment(true)} className="rounded-lg bg-[#004ac6] px-4 py-2 font-semibold text-white">Cobrar / aplicar anticipo</button>}
              </div>}
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Condiciones de pago de la nota
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                  {emittedInvoice.paymentsBreakdown ? (
                    <>
                      {emittedInvoice.paymentsBreakdown.efectivo > 0 && (
                        <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">Efectivo</span>
                          <span className="text-sm font-mono font-black text-slate-900">
                            ${emittedInvoice.paymentsBreakdown.efectivo.toFixed(2)}
                          </span>
                        </div>
                      )}
                      {emittedInvoice.paymentsBreakdown.transferencia > 0 && (
                        <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">Transferencia</span>
                          <span className="text-sm font-mono font-black text-slate-900">
                            ${emittedInvoice.paymentsBreakdown.transferencia.toFixed(2)}
                          </span>
                        </div>
                      )}
                      {emittedInvoice.paymentsBreakdown.tarjeta > 0 && (
                        <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">Tarjeta</span>
                          <span className="text-sm font-mono font-black text-slate-900">
                            ${emittedInvoice.paymentsBreakdown.tarjeta.toFixed(2)}
                          </span>
                        </div>
                      )}
                      {emittedInvoice.paymentsBreakdown.credito > 0 && (
                        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200">
                          <span className="text-[10px] font-bold text-amber-700 uppercase block">
                            Crédito ({emittedInvoice.paymentTermDays || 30}d)
                          </span>
                          <span className="text-sm font-mono font-black text-amber-900">
                            ${emittedInvoice.paymentsBreakdown.credito.toFixed(2)}
                          </span>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <span className="text-[10px] font-bold text-slate-400 uppercase block">
                        {emittedInvoice.paymentMethod}
                      </span>
                      <span className="ui-emphasis text-sm font-mono font-black text-slate-900">
                        ${emittedInvoice.total.toFixed(2)}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Panel de Notificación por Correo Electrónico */}
              <div className="p-4 rounded-lg bg-white border border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-[#004ac6]" />
                    <span className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                      Notificación por Correo Electrónico
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleResendEmail()}
                    disabled={emailStatus === "sending"}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-50 hover:bg-blue-100 text-[#004ac6] text-[11px] font-bold transition cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                    <span>{emailStatus === "sending" ? "Enviando..." : "Reenviar al Cliente"}</span>
                  </button>
                </div>

                <div className="text-xs text-slate-600 flex items-center justify-between bg-slate-50 px-3 py-2 rounded-md border border-slate-200/70">
                  <span>
                    Destinatario:{" "}
                    <strong className="text-slate-900">
                      {emittedInvoice.clientEmail || "Sin destinatario"}
                    </strong>
                  </span>
                  <Badge className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                    {emailStatus === "sent" ? "Aceptado por proveedor" : emailStatus === "sending" ? "Solicitando envío" : "Sin envío confirmado"}
                  </Badge>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="email"
                    placeholder="Enviar copia a otro correo (ej. contabilidad@empresa.com)..."
                    value={customCopyEmail}
                    onChange={(e) => setCustomCopyEmail(e.target.value)}
                    className="flex-1 text-xs py-1.5 px-3 rounded-lg border border-slate-300 bg-white outline-hidden focus:border-[#004ac6]"
                  />
                  <button
                    type="button"
                    disabled={!customCopyEmail.trim() || isSendingCustomEmail}
                    onClick={() => handleResendEmail(customCopyEmail.trim())}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-bold transition cursor-pointer"
                  >
                    {isSendingCustomEmail ? "Enviando..." : "Enviar Copia"}
                  </button>
                </div>
              </div>
            </div>

            {/* Cuadro de Totales Paso 2 */}
            <div className="lg:col-span-5">
              <div className="rounded-lg border-2 border-slate-900 overflow-hidden divide-y divide-slate-200 text-xs">
                <div className="flex justify-between px-4 py-2 bg-slate-50">
                  <span className="font-bold text-slate-600">Sub-total 15%:</span>
                  <span className="font-mono font-bold text-slate-900">
                    ${emittedInvoice.subtotal15.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between px-4 py-2">
                  <span className="font-bold text-slate-600">Sub-total 0%:</span>
                  <span className="font-mono font-bold text-slate-900">
                    ${emittedInvoice.subtotal0.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between px-4 py-2 bg-slate-50">
                  <span className="font-bold text-slate-600">Descuento Total:</span>
                  <span className="font-mono font-bold text-rose-600">
                    -${emittedInvoice.discountTotal.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between px-4 py-2">
                  <span className="font-bold text-[#004ac6]">IVA 15%:</span>
                  <span className="font-mono font-bold text-[#004ac6]">
                    ${emittedInvoice.ivaTotal.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between px-4 py-3 bg-slate-900 text-white text-sm font-black">
                  <span>TOTAL:</span>
                  <span className="ui-emphasis font-mono text-base">${emittedInvoice.total.toFixed(2)}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Modal RIDE / Ticket POS 80mm */}
        {showChargePayment && emittedCharge && <ChargePaymentModal charge={emittedCharge} onClose={() => setShowChargePayment(false)} />}
        <RidePreviewModal
          isOpen={isRideModalOpen}
          onClose={() => setIsRideModalOpen(false)}
          invoice={emittedInvoice}
          companyConfig={sriCompanyConfig}
          initialFormat={rideModalFormat}
        />

        <ConvertToSriInvoiceModal
          isOpen={isConvertSriOpen}
          sale={emittedInvoice}
          onClose={() => setIsConvertSriOpen(false)}
          onSuccess={(sriInv) => {
            setEmittedInvoice(sriInv);
            setRideModalFormat("ride");
            setIsRideModalOpen(true);
          }}
        />

        {/* Modal de Confirmación para Anular en Paso 2 */}
        {confirmDialog && confirmDialog.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
            <div className="w-full max-w-md bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden">
              <div className="p-5 space-y-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-rose-100 text-rose-600 flex items-center justify-center">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <h3 className="text-sm font-black text-slate-900">{confirmDialog.title}</h3>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">{confirmDialog.message}</p>
                <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setConfirmDialog(null)}
                    className="px-4 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={executeConfirmedAction}
                    className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                  >
                    Sí, Anular
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==========================================
  // RENDERIZADO PASO 1: FORMULARIO DE VENTA (FACTURA SRI / NOTA DE VENTA)
  // ==========================================
  return (
    <div className="space-y-4">
      {/* Barra Superior Compacta */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white px-4 py-3 rounded-xl border border-slate-200/80 shadow-2xs">
        <div className="flex items-center gap-3">
          <BackButton type="button" onClick={onBack} title="Volver al historial de ventas" label="Volver al historial de ventas" />
          <div>
            <h1 className="text-base font-black text-slate-900 tracking-tight">
              Nueva Nota de Venta
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {lastSavedTime && (
            <Badge className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
              <Save className="w-3.5 h-3.5 text-emerald-600" />
              <span>Borrador autoguardado {lastSavedTime}</span>
            </Badge>
          )}
          {(cartItems.length > 0 || selectedClientId || isConsumidorFinal) && (
            <button
              type="button"
              onClick={handleDiscardDraft}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold text-rose-600 hover:bg-rose-50 border border-rose-200 transition cursor-pointer"
              title="Descartar borrador y limpiar venta"
            >
              <Trash2 className="w-3 h-3" />
              <span>Descartar</span>
            </button>
          )}
          <Badge className="px-2.5 py-1 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-mono font-bold text-slate-700">
            Serie Activa: {selectedEstablecimiento || sriCompanyConfig.establecimiento || "010"}-
            {sriCompanyConfig.puntoEmision || "001"}
          </Badge>
          <Badge className="px-2.5 py-1 rounded-md text-[10px] font-bold uppercase border bg-blue-50 text-[#004ac6] border-blue-200">
            COMERCIAL / NOTA DE VENTA
          </Badge>
        </div>
      </div>

      {/* Banner de Borrador Recuperado */}
      {restoredDraftInfo && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-3 px-4 rounded-xl bg-blue-50/90 border border-blue-200 text-xs text-blue-900 shadow-2xs animate-in fade-in duration-200">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#004ac6] shrink-0" />
            <div>
              <span className="font-bold text-[#004ac6]">Borrador automático recuperado:</span>{" "}
              Se restauró tu venta en progreso
              {restoredDraftInfo.clientName ? ` para "${restoredDraftInfo.clientName}"` : ""}{" "}
              con {restoredDraftInfo.itemsCount} {restoredDraftInfo.itemsCount === 1 ? "ítem" : "ítems"}{" "}
              (guardado a las {new Date(restoredDraftInfo.savedAt).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" })}).
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRestoredDraftInfo(null)}
              className="px-3 py-1 bg-[#004ac6] hover:bg-[#003da6] text-white rounded-lg text-xs font-bold transition shadow-2xs cursor-pointer"
            >
              Continuar Venta
            </button>
            <button
              type="button"
              onClick={handleDiscardDraft}
              className="px-3 py-1 bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 rounded-lg text-xs font-bold transition shadow-2xs cursor-pointer"
            >
              Descartar
            </button>
          </div>
        </div>
      )}

      {recurringServicesInCart.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-slate-700">
          <span>Puedes emitir esta nota administrativa para el período que necesites. Es independiente del calendario del contrato; para liquidar un período recurrente sin duplicarlo, utiliza Ventas recurrentes.</span>
          <Link href={recurringHref} className="inline-flex items-center gap-1.5 font-bold text-[#004ac6] hover:underline">
            Ir a Ventas recurrentes <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}
      {/* Layout Principal: 12 Columnas (8 Izquierda Operativa + 4 Derecha Resumen y Pago) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* =======================================================
            COLUMNA IZQUIERDA (8 COLUMNAS): CLIENTE, DOCUMENTO Y CARRITO
           ======================================================= */}
        <div className="lg:col-span-8 space-y-4">
          {/* Bloque 1: Selección de Cliente + Parámetros del Comprobante */}
          <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
            <div className="grid grid-cols-1 gap-4 items-start">
              {/* Selector de Cliente */}
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                    Cliente <span className="text-rose-500">*</span>
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setIsConsumidorFinal(true);
                        setSelectedClientId("");
                        setShowClientDropdown(false);
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border transition cursor-pointer ${
                        isConsumidorFinal
                          ? "bg-slate-900 text-white border-slate-900"
                          : "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200"
                      }`}
                    >
                      <UserCheck className="w-3 h-3" />
                      <span>Consumidor Final</span>
                    </button>
                    <button
                      type="button"
                      disabled={!canCreateClient}
                      title={canCreateClient ? "Crear cliente" : "Necesitas el permiso Crear clientes desde Ventas"}
                      onClick={() => setShowNewClientModal(true)}
                      className="p-1 rounded-md bg-blue-50 hover:bg-blue-100 text-[#004ac6] border border-blue-200 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {selectedClient ? (
                  isConsumidorFinal ? (
                    <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-100 border border-slate-300">
                      <div className="min-w-0">
                        <div className="font-bold text-xs text-slate-900">CONSUMIDOR FINAL</div>
                        <div className="text-[10px] font-mono text-slate-500">C.I. / RUC: 9999999999999</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedClientId("");
                          setIsConsumidorFinal(false);
                        }}
                        className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-white transition cursor-pointer shrink-0"
                        title="Cambiar cliente"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-lg bg-blue-50/60 border border-blue-200 p-2.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="ui-emphasis font-bold text-xs text-slate-900 truncate" title={selectedClient.businessName}>
                            {selectedClient.businessName}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500 font-semibold">
                            {selectedClient.identificationType}: {limpiarIdentificacion(selectedClient.identificationNumber)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedClientId("");
                            setIsConsumidorFinal(false);
                          }}
                          className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-white transition cursor-pointer shrink-0"
                          title="Cambiar cliente"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-blue-200/60">
                        {(canOpenClientView("facturacion") || canAccessSubmodule(currentUser, "ventas", "notas_venta")) && <a
                          href={canOpenClientView("facturacion") ? `/clientes?id=${encodeURIComponent(selectedClient.id)}&tab=facturacion` : `/ventas?sub=notas_venta&cliente=${encodeURIComponent(selectedClient.id)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-white text-[#004ac6] border border-blue-200 hover:bg-blue-100/60 shadow-2xs transition cursor-pointer"
                          title="Ver facturas y notas de venta emitidas a este cliente en una nueva pestaña"
                        >
                          <DollarSign className="w-3 h-3 text-[#004ac6] shrink-0" />
                          <span>Historial de Facturación</span>
                          <ExternalLink className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                        </a>}
                        {canOpenClientView("contratos") && <a
                          href={`/clientes?id=${selectedClient.id}&tab=contratos`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-white text-slate-700 border border-slate-200 hover:bg-slate-100 shadow-2xs transition cursor-pointer"
                          title="Abrir servicios técnicos del cliente en una nueva pestaña"
                        >
                          <ShieldCheck className="w-3 h-3 text-slate-500 shrink-0" />
                          <span>Servicios</span>
                          <ExternalLink className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                        </a>}
                        {canOpenClientView("archivos") && <a
                          href={`/clientes?id=${selectedClient.id}&tab=archivos`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-bold bg-white text-slate-700 border border-slate-200 hover:bg-slate-100 shadow-2xs transition cursor-pointer"
                          title="Abrir archivos y contratos del cliente en una nueva pestaña"
                        >
                          <FolderArchive className="w-3 h-3 text-slate-500 shrink-0" />
                          <span>Archivos</span>
                          <ExternalLink className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                        </a>}
                      </div>
                    </div>
                  )
                ) : (
                  <div className="relative" ref={clientDropdownRef}>
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      ref={clientSearchInputRef}
                      type="text"
                      placeholder="Buscar por nombre, RUC o cédula..."
                      value={clientSearch}
                      onFocus={() => setShowClientDropdown(true)}
                      onClick={() => setShowClientDropdown(true)}
                      onChange={(e) => {
                        setClientSearch(e.target.value);
                        setShowClientDropdown(true);
                      }}
                      className="w-full text-xs pl-8 pr-3 py-2 rounded-lg border border-slate-300 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden"
                    />
                    {showClientDropdown && (
                      <div className="absolute z-30 mt-1 w-full bg-white rounded-lg shadow-xl border border-slate-200 max-h-60 overflow-y-auto divide-y divide-slate-100">
                        {filteredClients.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setSelectedClientId(c.id);
                              setIsConsumidorFinal(false);
                              setShowClientDropdown(false);
                              setClientSearch("");
                            }}
                            className="w-full text-left px-3 py-2 hover:bg-blue-50/60 transition flex items-center justify-between cursor-pointer"
                          >
                            <div className="min-w-0 pr-2">
                              <div className="ui-emphasis font-bold text-xs text-slate-900 truncate">
                                {c.businessName}
                              </div>
                              <div className="text-[10px] font-mono text-slate-500">
                                {limpiarIdentificacion(c.identificationNumber)}
                              </div>
                            </div>
                            <span className="text-[10px] font-semibold text-[#004ac6] shrink-0">
                              Seleccionar
                            </span>
                          </button>
                        ))}
                        <button
                          type="button"
                          disabled={!canCreateClient}
                          title={canCreateClient ? "Crear cliente" : "Necesitas el permiso Crear clientes desde Ventas"}
                          onClick={() => {
                            const possibleRuc = limpiarIdentificacion(clientSearch);
                            if (/^\d{7,13}$/.test(possibleRuc)) {
                              setNewClientRuc(possibleRuc);
                            }
                            setShowClientDropdown(false);
                            setShowNewClientModal(true);
                          }}
                          className="w-full text-left px-3 py-2 bg-slate-50 hover:bg-slate-100 text-[#004ac6] font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>+ Crear nuevo cliente / Consultar en SRI</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Configuración del Documento */}
              <div className="min-w-0 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {/* Tipo Documento (fijo: NOTA DE VENTA en el flujo comercial) */}
                <div className="col-span-2 sm:col-span-1">
                  <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                    Tipo Documento
                  </label>
                  <div className="w-full text-[11px] font-bold py-2 px-2.5 rounded-lg border bg-slate-900 text-white border-slate-900 flex items-center gap-1.5">
                    <Receipt className="w-3.5 h-3.5 text-[#c0ffa5] shrink-0" />
                    <span className="truncate">NOTA DE VENTA</span>
                  </div>
                </div>

                {/* Fecha Emisión */}
                <div>
                  <label htmlFor="new-sale-view-field-1" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                    Fecha Emisión *
                  </label>
                  <input id="new-sale-view-field-1"
                    type="date"
                    value={issueDate}
                    onChange={(e) => { setIssueDate(e.target.value); if (validDate(e.target.value)) setCreditDueDate(addDays(e.target.value, paymentTermDays)); }}
                    className="w-full text-[11px] font-semibold py-2 px-2 rounded-lg border border-slate-300 bg-white text-slate-800 outline-hidden focus:border-[#004ac6]"
                  />
                </div>

                {/* Establecimiento */}
                <div>
                  <label htmlFor="new-sale-view-field-2" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                    Establecimiento
                  </label>
                  <select id="new-sale-view-field-2"
                    value={selectedEstablecimiento}
                    onChange={(e) => setSelectedEstablecimiento(e.target.value)}
                    className="w-full text-[11px] font-semibold py-2 px-2 rounded-lg border border-slate-300 bg-white text-slate-800 outline-hidden focus:border-[#004ac6]"
                  >
                    <option value={sriCompanyConfig.establecimiento || "010"}>
                      {sriCompanyConfig.establecimiento || "010"} - Sucursal Principal
                    </option>
                    {sriCompanyConfig.establecimiento !== "010" && (
                      <option value="010">010 - Sucursal Operativa</option>
                    )}
                    {sriCompanyConfig.establecimiento !== "011" && (
                      <option value="011">011 - Sucursal 011</option>
                    )}
                    {sriCompanyConfig.establecimiento !== "001" && (
                      <option value="001">001 - Sucursal Matriz</option>
                    )}
                  </select>
                </div>

                {/* Bodega Despacho */}
                <div>
                  <label htmlFor="new-sale-view-field-3" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                    Bodega Despacho
                  </label>
                  <select id="new-sale-view-field-3"
                    value={warehouseId}
                    onChange={(e) => setWarehouseId(e.target.value)}
                    className="w-full text-[11px] font-semibold py-2 px-2 rounded-lg border border-slate-300 bg-white text-slate-800 outline-hidden focus:border-[#004ac6]"
                  >
                    {inventoryWarehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-2 sm:col-span-4">
                  <div className="w-full sm:w-48">
                    <label htmlFor="administrative-period" className="mb-1 block text-[10px] font-bold uppercase text-slate-600">Período de la nota (opcional)</label>
                    <input id="administrative-period" type="month" value={administrativePeriod} onChange={e => setAdministrativePeriod(e.target.value)}
                      className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-[11px]" />
                  </div>
                  <span className="pb-2 text-[10px] text-slate-500">Mes del servicio, independiente de la fecha de emisión.</span>
                </div>
              </div>
            </div>
          </div>

          {/* Bloque 2: Buscador de Productos + Descuento General + Tabla de Ítems */}
          <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              {/* Buscador de Productos y Botones Añadir / Crear (8 cols) */}
              <div className="md:col-span-8 space-y-1">
                <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  Buscar Producto / Servicio
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1" ref={productDropdownRef}>
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      ref={productSearchInputRef}
                      type="text"
                      placeholder="Escribe nombre, SKU o escanea código de barras..."
                      value={productSearch}
                      onFocus={() => setShowProductDropdown(true)}
                      onClick={() => setShowProductDropdown(true)}
                      onChange={(e) => {
                        setProductSearch(e.target.value);
                        setShowProductDropdown(true);
                      }}
                      className="w-full text-xs pl-8 pr-3 py-2 rounded-lg border border-slate-300 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-[#004ac6] outline-hidden"
                    />
                    {showProductDropdown && productSearch.trim().length > 0 && (
                      <div className="absolute z-30 mt-1 w-full bg-white rounded-lg shadow-xl border border-slate-200 max-h-64 overflow-y-auto divide-y divide-slate-100">
                        {filteredProducts.length === 0 ? (
                          <div className="p-3 text-center text-xs text-slate-500">
                            No se encontraron coincidencias. Usa el botón{" "}
                            <button
                              type="button"
                              disabled={!canCreateQuickProduct && !canCreateQuickService}
                              onClick={() => {
                                setShowProductDropdown(false);
                                setQuickProdName(productSearch);
                                setShowQuickProductModal(true);
                              }}
                              className="text-[#004ac6] font-bold underline cursor-pointer"
                            >
                              + Crear
                            </button>
                          </div>
                        ) : (
                          filteredProducts.map((prod) => {
                            const whStock = prod.tracksStock
                              ? Number(prod.stockByWarehouse?.[warehouseId] ?? prod.stock ?? 0)
                              : null;
                            return (
                              <button
                                key={prod.id}
                                type="button"
                                onClick={() => handleAddProductToCart(prod)}
                                className="w-full text-left px-3 py-2 hover:bg-blue-50/60 transition flex items-center justify-between cursor-pointer"
                              >
                                <div className="min-w-0 pr-2">
                                  <div className="font-bold text-xs text-slate-900 truncate">
                                    {prod.name}
                                  </div>
                                  <div className="text-[10px] font-mono text-slate-500 flex items-center gap-2">
                                    <span>SKU: {prod.sku}</span>
                                    {whStock !== null && (
                                      <span
                                        className={
                                          whStock > 0
                                            ? "text-emerald-600 font-bold"
                                            : "text-rose-600 font-bold"
                                        }
                                      >
                                        • Stock: {whStock}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div className="text-right shrink-0">
                                  <div className="font-mono font-bold text-xs text-slate-900">
                                    ${prod.salePrice.toFixed(2)}
                                  </div>
                                  <span className="text-[10px] text-slate-400">
                                    + IVA {prod.ivaRate}%
                                  </span>
                                </div>
                              </button>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowCatalogModal(true)}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Añadir</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowQuickProductModal(true)}
                    disabled={!canCreateQuickProduct && !canCreateQuickService}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Package className="w-3.5 h-3.5 text-[#004ac6]" />
                    <span>Crear</span>
                  </button>
                </div>
              </div>

              {/* Descuento General (4 cols) */}
              <div className="md:col-span-4 space-y-1">
                <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  Descuento General
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={globalDiscountType}
                    aria-label="Tipo de descuento general" disabled={!canApplyDiscounts}
                    onChange={(e) => {
                      const mode = e.target.value as DiscountMode;
                      setGlobalDiscountType(mode);
                      if (mode === "none" || mode === "no_iva") {
                        setGlobalDiscountValue(0);
                      }
                    }}
                    className="flex-1 text-xs font-semibold py-2 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-800 outline-hidden focus:border-[#004ac6]"
                  >
                    <option value="none">-- Sin Descuento --</option>
                    <option value="percentage">Porcentaje (%)</option>
                    <option value="amount">Monto Fijo ($)</option>
                    <option value="no_iva">Quitar IVA (Sin IVA)</option>
                  </select>

                  {(globalDiscountType === "percentage" || globalDiscountType === "amount") && (
                    <div className="relative w-24">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={globalDiscountValue || ""}
                        aria-label="Valor de descuento general" disabled={!canApplyDiscounts}
                        onChange={(e) =>
                          setGlobalDiscountValue(Math.max(0, parseFloat(e.target.value) || 0))
                        }
                        placeholder="0"
                        className="w-full text-xs font-mono font-bold py-2 pl-2 pr-5 rounded-lg border border-slate-300 bg-white text-right outline-hidden focus:border-[#004ac6]"
                      />
                      <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">
                        {globalDiscountType === "percentage" ? "%" : "$"}
                      </span>
                    </div>
                  )}

                  {globalDiscountType === "no_iva" && (
                    <Badge className="px-2 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-mono font-bold text-[10px] shrink-0">
                      -100% IVA
                    </Badge>
                  )}
                </div>
              </div>
            </div>

            {/* Tabla de Ítems del Carrito */}
            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-500 text-[10px] font-bold uppercase border-b border-slate-200">
                      <th className="py-2.5 px-3 w-20 text-center">Cant.</th>
                      <th className="py-2.5 px-3">Producto / Descripción</th>
                      <th className="py-2.5 px-3 w-28 text-right">Precio U.</th>
                      <th className="py-2.5 px-2 w-24 text-center">Dto.</th>
                      <th className="py-2.5 px-2 w-20 text-center">IVA</th>
                      <th className="py-2.5 px-3 w-28 text-right">Total</th>
                      <th className="py-2.5 px-2 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cartItems.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-12 text-center">
                          <div className="flex flex-col items-center justify-center gap-1.5 text-slate-400">
                            <Package className="w-7 h-7 stroke-[1.5]" />
                            <p className="text-xs font-medium">
                              Empieza buscando o escaneando un producto arriba
                            </p>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      cartItems.map((item, idx) => {
                        const calcItem = calculatedTotals.items[idx];
                        const hasLineDisc =
                          (item.discountType === "no_iva" || item.discountInput > 0) &&
                          calcItem &&
                          calcItem.discount > 0;

                        return (
                          <tr key={item.id} className="hover:bg-slate-50/60">
                            {/* Cantidad */}
                            <td className="py-2 px-2 text-center align-top">
                              <input
                                type="number"
                                min="0.01"
                                step="any"
                                value={item.quantity}
                                onChange={(e) =>
                                  handleUpdateCartItem(idx, {
                                    quantity: Math.max(0.01, parseFloat(e.target.value) || 1),
                                  })
                                }
                                className="w-16 text-center font-mono font-bold text-xs py-1 px-1.5 rounded-md border border-slate-300 bg-white"
                              />
                            </td>

                            {/* Producto / Descripción */}
                            <td className="py-2 px-3 align-top">
                              <input
                                type="text"
                                value={item.name}
                                onChange={(e) =>
                                  handleUpdateCartItem(idx, { name: e.target.value })
                                }
                                className="w-full font-bold text-slate-900 text-xs bg-transparent border-b border-transparent focus:border-slate-300 outline-hidden"
                              />
                              <input
                                type="text"
                                placeholder="Nota adicional o Serie/MAC opcional..."
                                value={item.description}
                                onChange={(e) =>
                                  handleUpdateCartItem(idx, { description: e.target.value })
                                }
                                className="w-full text-[10px] text-slate-500 bg-transparent border-b border-transparent focus:border-slate-200 outline-hidden mt-0.5"
                              />
                            </td>

                            {/* Precio Unitario */}
                            <td className="py-2 px-3 text-right align-top">
                              <span className="block text-[9px] text-slate-500">Sin IVA</span>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={item.unitPrice}
                                readOnly={!canEditPrices}
                                disabled={!canEditPrices}
                                onChange={(e) =>
                                  handleUpdateCartItem(idx, {
                                    unitPrice: Math.max(0, parseFloat(e.target.value) || 0),
                                    unitPriceWithTax: undefined,
                                  })
                                }
                                className="w-24 text-right font-mono font-semibold text-xs py-1 px-1.5 rounded-md border border-slate-300 bg-white disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                                title={!canEditPrices ? "No tienes permiso para modificar precios de catálogo" : undefined}
                              />
                              <label className="mt-1 block text-[9px] text-slate-500">Con IVA
                                <input type="number" min="0" step="0.01" aria-label={`Precio con IVA de ${item.name}`}
                                  value={calculatePriceWithTax(item.unitPrice, item.ivaRate)} disabled={!canEditPrices}
                                  onChange={e => handleUpdateCartItem(idx, { unitPrice: calculatePriceWithoutTax(Number(e.target.value), item.ivaRate), unitPriceWithTax: Number(e.target.value) })}
                                  className="mt-0.5 block w-24 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-1 text-right font-mono text-xs font-semibold text-emerald-800 disabled:opacity-60" />
                              </label>
                            </td>

                            {/* Botón de Descuento de Línea */}
                            <td className="py-2 px-2 text-center align-top">
                              <button
                                type="button"
                                disabled={!canApplyDiscounts}
                                onClick={() => openItemDiscountModal(idx)}
                                className={`px-2 py-1 rounded-md font-mono text-[10px] font-bold border transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                  hasLineDisc
                                    ? "bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100"
                                    : "bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200"
                                }`}
                                title={!canApplyDiscounts ? "No tienes permiso para aplicar descuentos manuales" : "Configurar descuento de esta línea"}
                              >
                                {item.discountType === "no_iva"
                                  ? "-IVA"
                                  : item.discountInput > 0
                                  ? item.discountType === "percentage"
                                    ? `-${item.discountInput}%`
                                    : `-$${item.discountInput}`
                                  : "0%"}
                              </button>
                            </td>

                            {/* Selector IVA */}
                            <td className="py-2 px-2 text-center align-top">
                              <select
                                value={item.ivaRate}
                                disabled={!canEditPrices}
                                onChange={(e) =>
                                  handleUpdateCartItem(idx, {
                                    ivaRate: Number(e.target.value),
                                    unitPriceWithTax: undefined,
                                  })
                                }
                                className="text-[11px] font-mono font-bold py-1 px-1.5 rounded-md border border-slate-300 bg-white text-slate-700"
                              >
                                <option value={15}>15%</option>
                                <option value={5}>5%</option>
                                <option value={0}>0%</option>
                              </select>
                            </td>

                            {/* Subtotal Línea */}
                            <td className="py-2 px-3 text-right font-mono font-bold text-slate-900 align-top pt-3">
                              ${(calcItem ? calcItem.subtotal : 0).toFixed(2)}
                            </td>

                            {/* Eliminar */}
                            <td className="py-2 px-2 text-center align-top pt-2.5">
                              <ActionIconButton action="delete" label="Eliminar registro" type="button" onClick={() => handleRemoveCartItem(idx)} />
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Acordeón: Datos Adicionales del Comprobante (Opcional) */}
            <div className="border-t border-slate-100 pt-2">
              <button
                type="button"
                onClick={() => setShowAdditionalInfo(!showAdditionalInfo)}
                className="flex items-center justify-between w-full text-left py-1.5 px-2 rounded-md hover:bg-slate-50 text-xs font-bold text-slate-600 transition cursor-pointer"
              >
                <span>Datos Adicionales del Comprobante (Opcional)</span>
                {showAdditionalInfo ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </button>

              {showAdditionalInfo && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 pb-1 px-2">
                  <div>
                    <label htmlFor="new-sale-view-field-4" className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                      Nro. Pedido / Ref. Externa
                    </label>
                    <input id="new-sale-view-field-4"
                      type="text"
                      placeholder="Ej. OC-2026-0089"
                      value={orderNumber}
                      onChange={(e) => setOrderNumber(e.target.value)}
                      className="w-full text-xs py-1.5 px-2.5 rounded-lg border border-slate-300 bg-white outline-hidden focus:border-[#004ac6]"
                    />
                  </div>
                  <div>
                    <label htmlFor="new-sale-view-field-5" className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                      Notas / Observaciones en RIDE
                    </label>
                    <input id="new-sale-view-field-5"
                      type="text"
                      placeholder="Garantía, condiciones de entrega..."
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      className="w-full text-xs py-1.5 px-2.5 rounded-lg border border-slate-300 bg-white outline-hidden focus:border-[#004ac6]"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* =======================================================
            COLUMNA DERECHA (4 COLUMNAS): RESUMEN, MULTIPAGO Y EMISIÓN
           ======================================================= */}
        <div className="lg:col-span-4 space-y-4">
          <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs space-y-4">
            {/* Cabecera RESUMEN con Badge Dinámico */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-800">
                Resumen
              </h3>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-mono font-bold text-slate-500">
                  {nextSequentialPreview}
                </span>
                <Badge
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                    documentType === "nota_venta"
                      ? "bg-slate-900 text-emerald-300"
                      : "bg-blue-50 text-[#004ac6] border border-blue-200"
                  }`}
                >
                  {documentType === "nota_venta" ? "Nota de Venta" : "Factura SRI"}
                </Badge>
              </div>
            </div>

            {/* Desglose de Subtotales e Impuestos */}
            <div className="space-y-1.5 text-xs">
              {Object.entries(calculatedTotals.basesByRate).map(([rate, base]) => <div key={rate} className="flex justify-between text-slate-600"><span>Subtotal {rate}%</span><span className="font-mono font-semibold text-slate-900">${Number(base).toFixed(2)}</span></div>)}
              {calculatedTotals.discountTotal > 0 && (
                <div className="flex justify-between text-rose-600 font-semibold">
                  <span>Descuento Total</span>
                  <span className="font-mono">-${calculatedTotals.discountTotal.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between text-slate-600">
                <span>IVA</span>
                <span className="font-mono font-semibold text-slate-900">
                  ${calculatedTotals.ivaTotal.toFixed(2)}
                </span>
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-baseline justify-between">
                <span className="text-xs font-black uppercase text-slate-900">
                  Total a Pagar
                </span>
                <span className="ui-emphasis text-2xl font-mono font-black text-[#004ac6]">
                  ${calculatedTotals.total.toFixed(2)}
                </span>
              </div>
            </div>

            {/* Alerta en vivo si es Factura > $50 con Consumidor Final */}
            {documentType === "factura" &&
              isConsumidorFinal &&
              calculatedTotals.total > 50 && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-[11px] space-y-1.5">
                  <div className="flex items-start gap-1.5 font-bold">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>Factura SRI a Consumidor Final supera $50.00</span>
                  </div>
                  <p className="text-[10px] text-amber-800">
                    Asigna un cliente con RUC/Cédula o cambia el documento a Nota de Venta.
                  </p>
                  <button
                    type="button"
                    onClick={() => setDocumentType("nota_venta")}
                    className="w-full py-1 rounded-md bg-amber-900 text-white font-bold text-[10px] hover:bg-amber-950 transition cursor-pointer"
                  >
                    Cambiar a Nota de Venta (Recibo)
                  </button>
                </div>
              )}

            {/* FORMA DE PAGO (MULTIPAGO COMBINABLE) */}
            <div className="pt-2 border-t border-slate-100 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700">
                  Forma de Pago
                </span>
                <span className="text-[11px] font-mono font-bold text-slate-500">
                  ${paymentSummary.totalEntered.toFixed(2)} / ${calculatedTotals.total.toFixed(2)}
                </span>
              </div>

              {/* 4 Botones Combinables */}
              <div className="grid grid-cols-4 gap-1.5">
                <button
                  type="button"
                  onClick={() => togglePaymentMethod("efectivo")}
                  className={`flex flex-col items-center justify-center py-2 px-1 rounded-lg border text-[10px] font-bold transition cursor-pointer ${
                    activeMethods.efectivo
                      ? "bg-[#004ac6] text-white border-[#004ac6] shadow-2xs"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <Banknote className="w-4 h-4 mb-0.5" />
                  <span>Efectivo</span>
                </button>

                <button
                  type="button"
                  onClick={() => togglePaymentMethod("transferencia")}
                  className={`flex flex-col items-center justify-center py-2 px-1 rounded-lg border text-[10px] font-bold transition cursor-pointer ${
                    activeMethods.transferencia
                      ? "bg-[#004ac6] text-white border-[#004ac6] shadow-2xs"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <Landmark className="w-4 h-4 mb-0.5" />
                  <span>Transf.</span>
                </button>

                <button
                  type="button"
                  onClick={() => togglePaymentMethod("tarjeta")}
                  className={`flex flex-col items-center justify-center py-2 px-1 rounded-lg border text-[10px] font-bold transition cursor-pointer ${
                    activeMethods.tarjeta
                      ? "bg-[#004ac6] text-white border-[#004ac6] shadow-2xs"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <CreditCard className="w-4 h-4 mb-0.5" />
                  <span>Tarjeta</span>
                </button>

                <button
                  type="button"
                  onClick={() => togglePaymentMethod("credito")}
                  className={`flex flex-col items-center justify-center py-2 px-1 rounded-lg border text-[10px] font-bold transition cursor-pointer ${
                    activeMethods.credito
                      ? "bg-[#004ac6] text-white border-[#004ac6] shadow-2xs"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <Clock className="w-4 h-4 mb-0.5" />
                  <span>Crédito</span>
                </button>
              </div>

              {/* Bloques de Entrada por cada Método Activo */}
              <div className="space-y-2">
                {activeMethods.efectivo && (
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-bold text-slate-600 uppercase">
                        Efectivo Recibido ($)
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setPaymentValues((prev) => ({
                            ...prev,
                            efectivo: calculatedTotals.total.toFixed(2),
                          }))
                        }
                        className="text-[10px] font-bold text-[#004ac6] hover:underline cursor-pointer"
                      >
                        Monto Exacto
                      </button>
                    </div>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={paymentValues.efectivo}
                      onChange={(e) =>
                        setPaymentValues((prev) => ({ ...prev, efectivo: e.target.value }))
                      }
                      className="w-full text-sm font-mono font-bold py-1.5 px-2.5 rounded-md border border-slate-300 bg-white text-slate-900 outline-hidden focus:border-[#004ac6]"
                    />
                  </div>
                )}

                {activeMethods.transferencia && (
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                    <div>
                      <label htmlFor="new-sale-view-field-6" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                        Monto Transferencia ($)
                      </label>
                      <input id="new-sale-view-field-6"
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0.00"
                        value={paymentValues.transferencia}
                        onChange={(e) =>
                          setPaymentValues((prev) => ({
                            ...prev,
                            transferencia: e.target.value,
                          }))
                        }
                        className="w-full text-xs font-mono font-bold py-1.5 px-2.5 rounded-md border border-slate-300 bg-white"
                      />
                    </div>
                    {bankAccounts.length > 0 && (
                      <div>
                        <label htmlFor="new-sale-view-field-7" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                          Cuenta Bancaria Destino
                        </label>
                        <select id="new-sale-view-field-7"
                          value={selectedBankAccountId}
                          onChange={(e) => setSelectedBankAccountId(e.target.value)}
                          className="w-full text-[11px] font-semibold py-1.5 px-2 rounded-md border border-slate-300 bg-white"
                        >
                          {bankAccounts.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.bankName} - {b.accountNumber}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div>
                      <input
                        type="text"
                        aria-label="N.º de comprobante de la transferencia"
                        placeholder="Nro. Comprobante / Ref. transferencia..."
                        value={transferenciaRef}
                        onChange={(e) => setTransferenciaRef(e.target.value)}
                        className="w-full text-[11px] py-1.5 px-2 rounded-md border border-slate-300 bg-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="new-sale-transfer-date" className="mb-1 block text-[10px] font-bold uppercase text-slate-600">
                        Fecha del pago
                      </label>
                      <input
                        id="new-sale-transfer-date"
                        type="date"
                        max={maxPaymentDateAllowed()}
                        value={transferenciaFecha}
                        onChange={event => setTransferenciaFecha(event.target.value)}
                        aria-describedby="new-sale-transfer-date-help"
                        className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      />
                      <p id="new-sale-transfer-date-help" className="mt-1 text-[10px] text-slate-600">
                        Si se deja vacía, se usa la fecha de emisión.
                      </p>
                    </div>
                  </div>
                )}

                {activeMethods.tarjeta && (
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                    <div>
                      <label htmlFor="new-sale-view-field-8" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                        Monto Tarjeta ($)
                      </label>
                      <input id="new-sale-view-field-8"
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0.00"
                        value={paymentValues.tarjeta}
                        onChange={(e) =>
                          setPaymentValues((prev) => ({ ...prev, tarjeta: e.target.value }))
                        }
                        className="w-full text-xs font-mono font-bold py-1.5 px-2.5 rounded-md border border-slate-300 bg-white"
                      />
                    </div>
                    <input
                      type="text"
                      placeholder="Nro. Lote / Voucher POS..."
                      value={tarjetaRef}
                      onChange={(e) => setTarjetaRef(e.target.value)}
                      className="w-full text-[11px] py-1.5 px-2 rounded-md border border-slate-300 bg-white"
                    />
                  </div>
                )}

                {activeMethods.credito && (
                  <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-bold text-amber-900 uppercase">
                        Monto a Crédito ($)
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowCreditModal(true)}
                        className="text-[10px] font-bold text-[#004ac6] underline cursor-pointer"
                      >
                        Plazo: {paymentTermDays} días ({creditDueDate})
                      </button>
                    </div>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={paymentValues.credito}
                      onChange={(e) =>
                        setPaymentValues((prev) => ({ ...prev, credito: e.target.value }))
                      }
                      className="w-full text-xs font-mono font-bold py-1.5 px-2.5 rounded-md border border-amber-300 bg-white"
                    />
                  </div>
                )}
              </div>

              {/* Recuadro de Cambio / Vuelto y Estado Cubierto */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="text-[9.5px] font-bold text-slate-400 uppercase block">
                    Cambio / Vuelto
                  </span>
                  <span className="text-sm font-mono font-black text-slate-900">
                    ${paymentSummary.change.toFixed(2)}
                  </span>
                </div>
                <div
                  className={`p-2.5 rounded-lg border ${
                    paymentSummary.isCovered
                      ? "bg-emerald-50/60 border-emerald-200 text-emerald-700"
                      : "bg-rose-50/60 border-rose-200 text-rose-700"
                  }`}
                >
                  <span className="text-[9.5px] font-bold uppercase block opacity-75">
                    Cubierto
                  </span>
                  <span className="ui-emphasis text-xs font-bold block">
                    {calculatedTotals.total === 0
                      ? (cartItems.length ? "Total cero" : "Sin ítems")
                      : !Object.values(activeMethods).some(Boolean)
                      ? "Selecciona método"
                      : paymentSummary.isCovered
                      ? paymentSummary.change > 0
                        ? "✓ Con vuelto"
                        : "✓ Exacto"
                      : `Falta $${paymentSummary.missing.toFixed(2)}`}
                  </span>
                </div>
              </div>
            </div>

            {/* Consola SRI en vivo (cuando está procesando o hay logs) */}
            {(isProcessing || sriLogs.length > 0) && documentType === "factura" && (
              <div className="rounded-lg bg-slate-950 text-slate-100 p-3 font-mono text-[10px] space-y-1 border border-slate-800">
                <div className="flex items-center justify-between text-slate-400 border-b border-slate-800 pb-1 mb-1">
                  <span className="flex items-center gap-1 font-bold text-sky-400">
                    <Terminal className="w-3 h-3" /> Consola SRI (Ecuador)
                  </span>
                  <span>XAdES-BES</span>
                </div>
                <div className="max-h-28 overflow-y-auto space-y-1">
                  {sriLogs.map((log, index) => (
                    <div key={index} className="text-emerald-300 leading-relaxed">
                      {log}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* BOTONES PRINCIPALES DE ACCIÓN: DIFERENCIACIÓN FACTURA SRI vs NOTA DE VENTA */}
            <div className="space-y-2 pt-1">
              {documentType === "nota_venta" ? (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => handleRequestAction("emit")}
                  className="w-full py-3 px-4 rounded-lg bg-[#1b1b1b] hover:bg-slate-800 disabled:opacity-50 text-white font-black text-xs shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4 text-[#c0ffa5]" />
                  <span>
                    {isProcessing ? "Registrando Nota de Venta..." : "Registrar Nota de Venta"}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => handleRequestAction("emit")}
                  className="w-full py-3 px-4 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] disabled:opacity-50 text-white font-black text-xs shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Zap className="w-4 h-4 text-amber-300" />
                  <span>
                    {isProcessing
                      ? "Firmando y Autorizando en SRI..."
                      : "Emitir Factura Electrónica (SRI)"}
                  </span>
                </button>
              )}

              <button
                type="button"
                disabled={isProcessing}
                onClick={() => handleRequestAction("draft")}
                className="w-full py-2 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5 text-slate-500" />
                <span>Guardar Borrador</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* =======================================================
          MODAL 1: DIÁLOGO DE VALIDACIÓN (SaleValidationDialog)
         ======================================================= */}
      {validationDialog && validationDialog.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-5 space-y-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-amber-100 text-amber-600 flex items-center justify-center shrink-0">
                  <AlertCircle className="w-5 h-5" />
                </div>
                <h3 className="text-sm font-black text-slate-900">{validationDialog.title}</h3>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{validationDialog.message}</p>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setValidationDialog(null)}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = validationDialog.targetSection;
                    setValidationDialog(null);
                    if (target === "client") {
                      clientSearchInputRef.current?.focus();
                      setShowClientDropdown(true);
                    } else if (target === "products") {
                      productSearchInputRef.current?.focus();
                    } else if (target === "switch_nota_venta") {
                      setDocumentType("nota_venta");
                    }
                  }}
                  className="px-4 py-1.5 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] text-white text-xs font-bold cursor-pointer"
                >
                  {validationDialog.actionLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =======================================================
          MODAL 2: DIÁLOGO DE CONFIRMACIÓN DE EMISIÓN / BORRADOR
         ======================================================= */}
      {confirmDialog && confirmDialog.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-5 space-y-3">
              <div className="flex items-center gap-3">
                <div
                  className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
                    documentType === "nota_venta"
                      ? "bg-emerald-100 text-emerald-700"
                      : "bg-blue-100 text-[#004ac6]"
                  }`}
                >
                  {documentType === "nota_venta" ? (
                    <Receipt className="w-5 h-5" />
                  ) : (
                    <ShieldCheck className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">{confirmDialog.title}</h3>
                  <span className="text-[11px] font-mono font-bold text-slate-500">
                    Total: ${calculatedTotals.total.toFixed(2)} USD
                  </span>
                </div>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{confirmDialog.message}</p>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setConfirmDialog(null)}
                  className="px-4 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={executeConfirmedAction}
                  className={`px-4 py-2 rounded-lg text-white text-xs font-bold cursor-pointer ${
                    documentType === "nota_venta"
                      ? "bg-slate-900 hover:bg-slate-800"
                      : "bg-[#004ac6] hover:bg-[#003ca3]"
                  }`}
                >
                  {confirmDialog.mode === "draft"
                    ? "Sí, Guardar Borrador"
                    : documentType === "nota_venta"
                    ? "Sí, Registrar Nota de Venta"
                    : "Sí, Emitir Factura SRI"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =======================================================
          MODAL 3: DESCUENTO / PROMO POR ÍTEM
         ======================================================= */}
      {editingDiscountIndex !== null && cartItems[editingDiscountIndex] && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-sm bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Tag className="w-4 h-4 text-emerald-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider">
                  Descuento de Ítem
                </h3>
              </div>
              <button aria-label="Cerrar"
                type="button"
                onClick={() => setEditingDiscountIndex(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-xs font-bold text-slate-800 truncate">
                {cartItems[editingDiscountIndex].name}
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => setItemModalDiscType("percentage")}
                  className={`py-2 px-2 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    itemModalDiscType === "percentage"
                      ? "bg-[#004ac6] text-white border-[#004ac6]"
                      : "bg-slate-50 text-slate-700 border-slate-200"
                  }`}
                >
                  % Porc.
                </button>
                <button
                  type="button"
                  onClick={() => setItemModalDiscType("amount")}
                  className={`py-2 px-2 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    itemModalDiscType === "amount"
                      ? "bg-[#004ac6] text-white border-[#004ac6]"
                      : "bg-slate-50 text-slate-700 border-slate-200"
                  }`}
                >
                  $ Monto
                </button>
                <button
                  type="button"
                  onClick={() => setItemModalDiscType("no_iva")}
                  className={`py-2 px-2 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    itemModalDiscType === "no_iva"
                      ? "bg-rose-600 text-white border-rose-600"
                      : "bg-slate-50 text-slate-700 border-slate-200"
                  }`}
                >
                  Quitar IVA
                </button>
              </div>

              {itemModalDiscType !== "no_iva" ? (
                <div>
                  <label htmlFor="new-sale-view-field-9" className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    {itemModalDiscType === "percentage"
                      ? "Porcentaje de Descuento (%)"
                      : "Monto de Descuento ($)"}
                  </label>
                  <input id="new-sale-view-field-9"
                    type="number"
                    min="0"
                    step="0.01"
                    value={itemModalDiscValue}
                    onChange={(e) => setItemModalDiscValue(e.target.value)}
                    placeholder="0.00"
                    className="w-full text-sm font-mono font-bold py-2 px-3 rounded-lg border border-slate-300"
                  />
                </div>
              ) : (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px]">
                  Se descontará proporcionalmente el IVA ({cartItems[editingDiscountIndex].ivaRate}%) para que el cliente pague exactamente el precio base.
                </div>
              )}

              <div className="flex justify-between gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    handleUpdateCartItem(editingDiscountIndex, {
                      discountType: "percentage",
                      discountInput: 0,
                    });
                    setEditingDiscountIndex(null);
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold text-rose-600 hover:bg-rose-50 cursor-pointer"
                >
                  Quitar Dto.
                </button>
                <button
                  type="button"
                  onClick={applyItemDiscountModal}
                  className="px-4 py-1.5 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] text-white text-xs font-bold cursor-pointer"
                >
                  Aplicar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =======================================================
          MODAL 4: SEGUIMIENTO DE CUENTA POR COBRAR (CRÉDITO)
         ======================================================= */}
      {showCreditModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="credit-followup-title" className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-white rounded-xl shadow-2xl border border-slate-200">
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-400" />
                <h3 id="credit-followup-title" className="text-xs font-bold uppercase tracking-wider">
                  Seguimiento de Cuenta por Cobrar
                </h3>
              </div>
              <button aria-label="Cerrar"
                type="button"
                onClick={() => setShowCreditModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="ui-emphasis text-xs font-semibold">{selectedClient?.businessName || "Selecciona un cliente"}</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs tabular-nums">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="text-[10px] font-bold text-slate-400 uppercase block">
                    Deuda Actual Cliente
                  </span>
                  <span className="text-sm font-mono font-bold text-slate-900">
                    ${clientDebt.toFixed(2)}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200">
                  <span className="text-[10px] font-bold text-amber-700 uppercase block">
                    Crédito Venta Actual
                  </span>
                  <span className="text-sm font-mono font-black text-amber-900">
                    ${paymentSummary.credito.toFixed(2)}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-blue-50 border border-blue-200">
                  <span className="text-[10px] font-bold text-blue-800 block">Saldo a favor disponible</span>
                  <strong className="ui-emphasis mt-1 block text-sm font-mono text-[#004ac6]">{canViewClientCredit ? `$${clientCredit.total.toFixed(2)}` : "Sin acceso"}</strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="text-[10px] font-bold text-slate-600 block">Deuda de esta venta si aplicas el saldo</span>
                  <strong className="ui-emphasis mt-1 block text-sm font-mono">{canViewClientCredit ? `$${Math.max(0, paymentSummary.credito - clientCredit.total).toFixed(2)}` : "—"}</strong>
                </div>
              </div>

              {canViewClientCredit && <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs">
                <p className="ui-emphasis font-semibold text-blue-900">{clientCredit.total > 0 ? `Los anticipos pueden cubrir hasta $${Math.min(clientCredit.total, paymentSummary.credito).toFixed(2)} de esta venta.` : "Este cliente no tiene anticipos disponibles."}</p>
                <p className="mt-1 text-slate-600">Registrar la venta a crédito crea la deuda. Después pulsa «Cobrar / aplicar anticipo» para elegir el importe y confirmar el uso del saldo a favor. Cerrar este cuadro no aplica anticipos.</p>
                {clientCredit.advances.length > 0 && <details className="mt-2">
                  <summary className="cursor-pointer font-semibold text-[#004ac6]">Ver detalle de {clientCredit.advances.length} anticipo(s)</summary>
                  <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto">
                    {clientCredit.advances.map(advance => <li key={advance.id} className="flex flex-wrap justify-between gap-1 border-t border-blue-100 py-1"><span>{advance.date} · {advance.reference || advance.notes || "Sin referencia"}</span><strong>${Number(advance.remaining).toFixed(2)}</strong></li>)}
                  </ul>
                </details>}
              </div>}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="new-sale-view-field-10" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                    Plazo de Crédito (Días)
                  </label>
                  <select id="new-sale-view-field-10"
                    value={paymentTermDays}
                    onChange={(e) => {
                      const days = Number(e.target.value);
                      setPaymentTermDays(days);
                      if (validDate(issueDate)) setCreditDueDate(addDays(issueDate, days));
                    }}
                    className="w-full text-xs font-bold py-2 px-2.5 rounded-lg border border-slate-300 bg-white"
                  >
                    <option value={15}>15 Días</option>
                    <option value={30}>30 Días</option>
                    <option value={45}>45 Días</option>
                    <option value={60}>60 Días</option>
                    <option value={90}>90 Días</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="new-sale-view-field-11" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                    Fecha de Vencimiento
                  </label>
                  <input id="new-sale-view-field-11"
                    type="date"
                    min={issueDate}
                    value={creditDueDate}
                    onChange={(e) => setCreditDueDate(e.target.value)}
                    className="w-full text-xs font-semibold py-2 px-2.5 rounded-lg border border-slate-300 bg-white"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="new-sale-view-field-12" className="block text-[10px] font-bold text-slate-600 uppercase mb-1">
                  Observaciones de Cobranza
                </label>
                <input id="new-sale-view-field-12"
                  type="text"
                  maxLength={500}
                  placeholder="Acuerdo de pago, contacto de tesorería..."
                  value={creditNotes}
                  onChange={(e) => setCreditNotes(e.target.value)}
                  className="w-full text-xs py-2 px-3 rounded-lg border border-slate-300"
                />
              </div>

              <div className="flex justify-end pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCreditModal(false)}
                  className="px-4 py-2 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] text-white text-xs font-bold cursor-pointer"
                >
                  Confirmar Plazo
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =======================================================
          MODAL 5: CREACIÓN RÁPIDA DE CLIENTE CON CONSULTA SRI
         ======================================================= */}
      {showNewClientModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider">
                  Nuevo Cliente (Rápido)
                </h3>
              </div>
              <button aria-label="Cerrar"
                type="button"
                onClick={() => setShowNewClientModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveQuickClient} className="p-5 space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  RUC / Cédula (Sin espacios) *
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={newClientRuc}
                    onChange={(e) => {
                      const cleanVal = e.target.value.replace(/\s+/g, "");
                      setNewClientRuc(cleanVal);
                      setNewClientSriMeta((prev) => ({ ...prev, sriValidated: false }));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleLookupClientSri();
                      }
                    }}
                    placeholder="Ej. 1790016919001"
                    className="flex-1 text-xs font-mono py-2 px-3 rounded-lg border border-slate-300"
                  />
                  <button
                    type="button"
                    onClick={handleLookupClientSri}
                    disabled={isLookingUpSri}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] text-white text-xs font-bold transition cursor-pointer shrink-0"
                  >
                    {isLookingUpSri ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{isLookingUpSri ? "Consultando..." : "Autocompletar SRI"}</span>
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="new-sale-view-field-13" className="block text-[11px] font-bold text-slate-700 mb-1">
                  Razón Social / Nombres Completos *
                </label>
                <input id="new-sale-view-field-13"
                  type="text"
                  required
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                  placeholder="NOMBRE O EMPRESA S.A."
                  className="w-full text-xs py-2 px-3 rounded-lg border border-slate-300 uppercase"
                />
              </div>

              {newClientSriMeta.sriValidated && (
                <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[10px] text-emerald-800 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    Extraído del Catastro SRI
                  </span>
                  <span className="font-mono uppercase">
                    Régimen: {(newClientSriMeta.tipoContribuyente || "general").replace(/_/g, " ")}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="new-sale-view-field-14" className="block text-[11px] font-bold text-slate-700 mb-1">
                    Correo para RIDE
                  </label>
                  <input id="new-sale-view-field-14"
                    type="email"
                    value={newClientEmail}
                    onChange={(e) => setNewClientEmail(e.target.value.replace(/\s+/g, ""))}
                    placeholder="cliente@correo.com"
                    className="w-full text-xs py-2 px-3 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label htmlFor="new-sale-view-field-15" className="block text-[11px] font-bold text-slate-700 mb-1">
                    Teléfono / Celular
                  </label>
                  <input id="new-sale-view-field-15"
                    type="text"
                    value={newClientPhone}
                    onChange={(e) => setNewClientPhone(e.target.value)}
                    placeholder="0999999999"
                    className="w-full text-xs py-2 px-3 rounded-lg border border-slate-300"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="new-sale-view-field-16" className="block text-[11px] font-bold text-slate-700 mb-1">
                  Dirección Fiscal
                </label>
                <input id="new-sale-view-field-16"
                  type="text"
                  value={newClientAddress}
                  onChange={(e) => setNewClientAddress(e.target.value)}
                  className="w-full text-xs py-2 px-3 rounded-lg border border-slate-300"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowNewClientModal(false)}
                  className="px-4 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] text-white text-xs font-bold cursor-pointer"
                >
                  Guardar y Seleccionar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =======================================================
          MODAL 6: BÚSQUEDA AVANZADA DE PRODUCTOS (CATÁLOGO)
         ======================================================= */}
      {showCatalogModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-3xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider">
                  Catálogo de Productos y Servicios
                </h3>
              </div>
              <button aria-label="Cerrar"
                type="button"
                onClick={() => setShowCatalogModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Filtrar por nombre o SKU..."
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    className="w-full text-xs pl-8 pr-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <select
                  value={catalogCategory}
                  onChange={(e) => setCatalogCategory(e.target.value)}
                  className="text-xs font-semibold py-2 px-3 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="all">Todas las Categorías</option>
                  {inventoryCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                {catalogFilteredProducts.map((prod) => {
                  const inCartItem = cartItems.find((i) => i.productId === prod.id);
                  const whStock = prod.tracksStock
                    ? Number(prod.stockByWarehouse?.[warehouseId] ?? prod.stock ?? 0)
                    : null;

                  return (
                    <div
                      key={prod.id}
                      className="flex items-center justify-between px-4 py-2.5 hover:bg-slate-50"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-xs text-slate-900">{prod.name}</span>
                          {inCartItem && (
                            <Badge className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                              En Carrito ({inCartItem.quantity})
                            </Badge>
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">
                          SKU: {prod.sku} | IVA: {prod.ivaRate}%{" "}
                          {whStock !== null && `| Stock Bodega: ${whStock}`}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-mono font-bold text-xs text-slate-900">
                          ${prod.salePrice.toFixed(2)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAddProductToCart(prod)}
                          className="px-3 py-1.5 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] text-white text-xs font-bold cursor-pointer"
                        >
                          + Añadir
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setShowCatalogModal(false)}
                  className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold cursor-pointer"
                >
                  Listo
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =======================================================
          MODAL 7: CREAR PRODUCTO / SERVICIO RÁPIDO
         ======================================================= */}
      {showQuickProductModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-white rounded-xl shadow-2xl border border-slate-200">
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-emerald-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider">
                  Crear Producto / Servicio Rápido
                </h3>
              </div>
              <button aria-label="Cerrar"
                type="button"
                disabled={isCreatingProduct}
                onClick={() => setShowQuickProductModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveQuickProduct} className="p-5 space-y-3">
              <fieldset disabled={isCreatingProduct} className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="quick-product-type" className="block text-[11px] font-bold text-slate-700 mb-1">Tipo de artículo *</label>
                  <select id="quick-product-type" required value={quickProdType} onChange={e => changeQuickProductType(e.target.value as "producto" | "servicio")} className="w-full text-xs py-2 px-3 rounded-lg border border-slate-300 bg-white">
                    {canCreateQuickProduct && <option value="producto">Producto</option>}
                    {canCreateQuickService && <option value="servicio">Servicio</option>}
                  </select>
                </div>
                <div>
                  <label htmlFor="quick-product-category" className="block text-[11px] font-bold text-slate-700 mb-1">Categoría</label>
                  <select id="quick-product-category" value={quickProdCategoryId} onChange={e => setQuickProdCategoryId(e.target.value)} className="w-full text-xs py-2 px-3 rounded-lg border border-slate-300 bg-white">
                    <option value="">Sin categoría</option>
                    {quickProductCategories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
                  </select>
                </div>
              </div>
              {quickProductCategories.length === 0 && <p className="text-[11px] text-slate-500">No hay categorías para este tipo de artículo. Puedes crearlas en Inventarios → Categorías.</p>}
              <div>
                <label htmlFor="new-sale-view-field-17" className="block text-[11px] font-bold text-slate-700 mb-1">
                  Nombre del Producto o Servicio *
                </label>
                <input id="new-sale-view-field-17"
                  type="text"
                  required
                  value={quickProdName}
                  onChange={(e) => setQuickProdName(e.target.value)}
                  placeholder="Ej. Router Mikrotik hAP ac3 / Instalación Fibra"
                  className="w-full text-xs py-2 px-3 rounded-lg border border-slate-300"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="new-sale-view-field-18" className="block text-[11px] font-bold text-slate-700 mb-1">
                    Código SKU (Opcional)
                  </label>
                  <input id="new-sale-view-field-18"
                    type="text"
                    value={quickProdSku}
                    onChange={(e) => setQuickProdSku(e.target.value)}
                    placeholder="Auto-generado"
                    className="w-full text-xs font-mono py-2 px-3 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label htmlFor="new-sale-view-field-19" className="block text-[11px] font-bold text-slate-700 mb-1">
                    Tarifa IVA
                  </label>
                  <select id="new-sale-view-field-19"
                    value={quickProdIva}
                    onChange={(e) => setQuickProdIva(Number(e.target.value) as 0 | 5 | 15)}
                    className="w-full text-xs font-bold py-2 px-3 rounded-lg border border-slate-300 bg-white"
                  >
                    <option value={15}>IVA 15%</option>
                    <option value={5}>IVA 5%</option>
                    <option value={0}>IVA 0%</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label htmlFor="new-sale-view-field-20" className="block text-[11px] font-bold text-slate-700 mb-1">
                    P. Venta (Sin IVA) *
                  </label>
                  <input id="new-sale-view-field-20"
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    value={quickProdPrice}
                    onChange={(e) => setQuickProdPrice(e.target.value)}
                    placeholder="0.00"
                    className="w-full text-xs font-mono font-bold py-2 px-2.5 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label htmlFor="new-sale-view-field-21" className="block text-[11px] font-bold text-slate-700 mb-1">
                    Costo Base ($)
                  </label>
                  <input id="new-sale-view-field-21"
                    type="number"
                    min="0"
                    step="0.01"
                    value={quickProdCost}
                    onChange={(e) => setQuickProdCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full text-xs font-mono py-2 px-2.5 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label htmlFor="new-sale-view-field-22" className="block text-[11px] font-bold text-slate-700 mb-1">
                    Stock Inicial
                  </label>
                  <input id="new-sale-view-field-22"
                    type="number"
                    min="0"
                    disabled={quickProdType === "servicio" || !quickProdTracksStock}
                    value={quickProdStock}
                    onChange={(e) => setQuickProdStock(e.target.value)}
                    className="w-full text-xs font-mono py-2 px-2.5 rounded-lg border border-slate-300 disabled:bg-slate-100"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  disabled={quickProdType === "servicio"}
                  checked={quickProdTracksStock}
                  onChange={(e) => { setQuickProdTracksStock(e.target.checked); if (!e.target.checked) setQuickProdStock("0"); }}
                  className="rounded border-slate-300"
                />
                <span>Controlar stock en Kardex</span>
              </label>
              {quickProdType === "servicio" && <p className="text-[11px] text-slate-500">Los servicios se guardan sin existencias ni movimientos de Kardex.</p>}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowQuickProductModal(false)}
                  className="px-4 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isCreatingProduct}
                  className="px-4 py-2 rounded-lg bg-[#004ac6] hover:bg-[#003ca3] text-white text-xs font-bold cursor-pointer"
                >
                  {isCreatingProduct ? "Creando..." : "Crear y Añadir"}
                </button>
              </div>
              </fieldset>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
