import { randomUUID } from "node:crypto";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import type { UserProfile } from "@/types";
import { adminServices } from "./admin.ts";
import { HttpError, requirePermission } from "./security.ts";
import { digest, recordOperation, type Effect } from "./operation-log.ts";
import { calculateLines, cents, money, chargeBalance, maxPaymentDateAllowed, planManualServicePeriod, scheduledServicePeriods, paymentDueOnIssue, serviceBillingStart, initialServicePeriod, isServiceBillable, nextRenewalAfterPeriod, resolveInitialRenewalDate, validDate, CommercialValidationError, type EligibleServicePeriod, type RecordData as Row } from "../commercial-core.ts";
import { roundUnitPrice } from "../pricing.ts";
import { canCreateSalesClient } from "../sales-workspace.ts";
import { getEcuadorDate } from "../date-utils.ts";
import { defaultExpenseCategories } from "../expense-categories.ts";
import { allocateClientCredit } from "../client-credit.ts";
import { schemas } from "./schemas.ts";
import { canUser, canViewServicePrices, canAccessSubmodule, canViewFinancialAmounts, canConvertBillingQuote } from "../permissions.ts";
import { servicePriceFields, visibleServiceData } from "../service-visibility.ts";
import { assertPurchaseActive, availablePurchaseNumber, editPurchase, deletePurchase, resolvePurchaseSupplier } from "./purchase-corrections.ts";
import { assertReceiptVersion, correctDirectReceipt, correctReleasedAdvance, receiptChange, verifyReceiptAccount } from "./received-payment-corrections.ts";
import { recurringNoteMatches } from "./recurring-note-matches.ts";

export const commercialActions = ["createClient", "assignService", "editService", "setServiceBillingExclusion", "reconcileRecurringPeriod", "issueSale", "convertQuote", "editSale", "recur", "payCharge", "editReceivedPayment", "voidReceivedPayment", "advance", "editAdvance", "voidAdvance", "applyAdvance", "applyClientCredit", "cancelSale", "cancelCharge", "retireClient", "retireService", "bankMovement", "transfer", "purchase", "editPurchase", "deletePurchase", "paySupplier", "cancelAdvance", "createProduct", "editProduct", "inventoryTransfer", "inventoryAdjustment", "supplierCredit", "supplierDebit", "createBank", "editBank", "adjustBank", "manualCharge", "startRun", "processRun", "expense", "editExpense", "deleteExpense", "reverseApplication"] as const;
export type CommercialCommand = { action: typeof commercialActions[number]; operationId: string; data: Row };

export class Context {
  original = new Map<string, Row | null>();
  writes = new Map<string, Row>();
  db: Firestore; tx: Transaction; user: UserProfile; operationId: string;
  readonly today: string;
  readonly maxPaymentDate: string;
  constructor(db: Firestore, tx: Transaction, user: UserProfile, operationId: string, today = getEcuadorDate()) {this.db=db;this.tx=tx;this.user=user;this.operationId=operationId;this.today=today;this.maxPaymentDate=maxPaymentDateAllowed(today);}
  async get(collection: string, id: string, required = true): Promise<Row> {
    if (!id || id.includes("/")) throw new HttpError(400,"Referencia inválida.");
    const key = collection + "/" + id;
    if (!this.original.has(key)) { const snap = await this.tx.get(this.db.doc(key)); this.original.set(key, snap.exists ? { ...snap.data(), id: snap.id } : null); }
    const row = this.writes.get(key) || this.original.get(key);
    if (!row && required) throw new HttpError(404,`Registro inexistente: ${collection}.`);
    return row || {};
  }
  async list(collection: string, field?: string, value?: unknown): Promise<Row[]> {
    const query = field ? this.db.collection(collection).where(field,"==",value) : this.db.collection(collection);
    const snap = await this.tx.get(query);
    const rows = snap.docs.map(d => { const row = { ...d.data(), id:d.id }; const key=collection+"/"+d.id; if(!this.original.has(key)) this.original.set(key,row); return this.writes.get(key) || row; });
    for (const [key,row] of this.writes) if (key.startsWith(collection+"/") && !rows.some(r=>r.id===row.id) && (!field || row[field]===value)) rows.push(row);
    return rows;
  }
  put(collection: string, row: Row) {
    const key=collection+"/"+row.id, old=this.original.get(key);
    this.writes.set(key, JSON.parse(JSON.stringify({ ...row, version:Number(old?.version || 0)+1, createdAt:old?.createdAt || row.createdAt || new Date().toISOString(), updatedAt:new Date().toISOString() })));
  }
  async clientBalance(clientId: string) {
    if (clientId === "cf-9999999999999") return;
    const client=await this.get("clients",clientId), charges=await this.list("monthlyCharges","clientId",clientId);
    this.put("clients",{...client,currentBalance:money(charges.reduce((s,c)=>s+chargeBalance(c),0))});
  }
  async bank(amount: number, bankId: string, originId: string, data: Row) {
    if (!validDate(data.date) || data.date > this.maxPaymentDate) throw new HttpError(400, "La fecha del movimiento debe ser válida y no puede ser futura más allá de la ventana bancaria (7 días).");
    const bank=await this.get("bankAccounts",bankId);
    if(bank.status!=="activa") throw new HttpError(400,"La cuenta está inactiva.");
    if(!amount) throw new HttpError(400,"El movimiento debe ser mayor que cero.");
    if(amount<0&&cents(bank.currentBalance)+amount<0&&!bank.allowOverdraft)throw new HttpError(409,"Saldo insuficiente en la cuenta de salida.");
    const id=randomUUID();
    const movement={...data,id,bankAccountId:bankId,bankAccountName:bank.bankName,amount:money(Math.abs(amount)),type:amount>0?"ingreso":"egreso",relatedEntityId:originId,operationId:this.operationId};
    this.put("financialMovements",movement);
    this.put("bankAccounts",{...bank,currentBalance:money(cents(bank.currentBalance)+amount)});
    return id;
  }
  async stock(productId:string,warehouseId:string,delta:number,unitCost:number,type:string,referenceId:string,referenceDocNumber:string,concept:string) {
    if(!Number.isFinite(delta)||!delta||Math.abs(delta)>1_000_000||!Number.isFinite(unitCost)||unitCost<0)throw new HttpError(400,"Cantidad o costo inválido.");
    const product=await this.get("inventoryProducts",productId),wh=await this.get("inventoryWarehouses",warehouseId);
    if(!product.tracksStock||product.type==="servicio")throw new HttpError(400,"El servicio no tiene existencias físicas.");
    const current=Number(product.stockByWarehouse?.[warehouseId]||0),stock=Number(product.stock)+delta;
    if(current+delta<0||stock<0)throw new HttpError(409,"Stock insuficiente.");
    const average=stock===0?0:delta>0||type==="SUPPLIER_RETURN"?(Number(product.stock)*Number(product.baseCost)+delta*unitCost)/stock:Number(product.baseCost);
    if(average<0)throw new HttpError(409,"La valoración histórica requiere conciliación antes del ajuste.");
    this.put("inventoryProducts",{...product,stock,stockByWarehouse:{...product.stockByWarehouse,[warehouseId]:current+delta},baseCost:average});
    const movement={id:randomUUID(),date:getEcuadorDate(),productId,productName:product.name,warehouseId,warehouseName:wh.name,type,referenceId,referenceDocNumber,concept,
      ...(delta>0?{entryQuantity:delta,entryUnitCost:unitCost,entryTotalCost:money(cents(delta*unitCost))}:{exitQuantity:-delta,exitUnitCost:unitCost,exitTotalCost:money(cents(-delta*unitCost))}),
      balanceQuantity:current+delta,balanceAverageCost:average,balanceTotalCost:money(cents((current+delta)*average))};
    this.put("inventoryKardex",movement);return movement;
  }
  commit(type: string, result: unknown, requestHash: string) {
    if(this.writes.size>180) throw new HttpError(400,"La operación supera 180 registros; divide el trabajo en unidades menores.");
    const effects:Effect[]=[];
    for(const [key,after] of this.writes) { const split=key.indexOf("/"); effects.push({collection:key.slice(0,split),id:key.slice(split+1),beforeVersion:this.original.get(key)?.version??null,after}); }
    if(Buffer.byteLength(JSON.stringify({effects,result}))>850000) throw new HttpError(413,"Operación demasiado grande para su registro atómico.");
    for(const [key,row] of this.writes) this.tx.set(this.db.doc(key),row);
    recordOperation(this.tx,this.db,this.user,type,effects,this.operationId,JSON.parse(JSON.stringify({requestHash,result:result ?? null})));
  }
}

function checkedAmount(value: unknown) { const amount=cents(value); if(amount<=0) throw new HttpError(400,"El importe debe ser mayor que cero."); return amount; }
function checkedDate(value: string | undefined) { const date=value || getEcuadorDate(); if(!validDate(date)) throw new HttpError(400,"Fecha inválida."); return date; }

function saleTransferDate(value: unknown, today: string) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !validDate(value) || value > maxPaymentDateAllowed(today)) {
    throw new HttpError(400, "Ingresa una fecha de transferencia válida que no sea futura más allá de la ventana bancaria (7 días).");
  }
  return value;
}

async function expenseInput(c: Context, data: Row, old?: Row) {
  const fields = ["supplierId", "supplierName", "bankAccountId", "category", "amount", "expenseDate", "description", "invoiceNumber", "paymentMethod"];
  const input = schemas.expenses.parse(Object.fromEntries(fields.map(key => [key, data[key]])));
  const amount = checkedAmount(input.amount), date = checkedDate(input.expenseDate);
  if (date > c.maxPaymentDate) throw new HttpError(400, "La fecha del gasto no puede ser futura más allá de la ventana bancaria (7 días).");
  const configured = await c.get("expenseCategories", input.category, false);
  const category = configured.id ? configured : defaultExpenseCategories.find(item => item.id === input.category);
  if (!category?.active && input.category !== old?.category) throw new HttpError(400, "Selecciona una categoría de gasto activa.");
  const supplier = input.supplierId ? await c.get("suppliers", input.supplierId) : undefined;
  if (supplier?.status === "inactivo" && supplier.id !== old?.supplierId) throw new HttpError(400, "El proveedor seleccionado está inactivo.");
  return { ...input, supplierName: supplier?.razonSocial || input.supplierName, supplierRuc: supplier?.ruc, amount: money(amount), expenseDate: date };
}

async function expenseMovement(c: Context, expense: Row) {
  const movement = expense.movementId ? await c.get("financialMovements", expense.movementId, false) : {};
  if (!movement.id || movement.status === "anulado" || movement.type !== "egreso"
    || movement.expenseId !== expense.id || movement.relatedEntityId !== expense.id
    || movement.bankAccountId !== expense.bankAccountId || cents(movement.amount) !== cents(expense.amount)) {
    throw new HttpError(409, "El movimiento vinculado al gasto requiere conciliación antes de corregirlo. No se modificó el saldo.");
  }
  return movement;
}

async function advanceMovement(c: Context, advance: Row) {
  const movement = advance.movementId ? await c.get("financialMovements", advance.movementId, false) : {};
  if (!movement.id || movement.status === "anulado" || movement.type !== "ingreso" || movement.category !== "anticipo_cliente" || movement.relatedEntityId !== advance.id
    || movement.bankAccountId !== advance.bankAccountId || cents(movement.amount) !== cents(advance.amount)) {
    throw new HttpError(409, "Este saldo proviene de otro cobro o requiere conciliación. Corrige el cobro de origen; no se modificó el saldo bancario.");
  }
  return movement;
}

async function hydrateServiceForBilling(c: Context, service: Row): Promise<Row> {
  if (service.ivaRate !== undefined && service.ivaRate !== null && Number.isFinite(Number(service.ivaRate))) {
    return service;
  }
  const refId = String(service.inventoryProductId || service.planId || "");
  if (!refId) return service;
  const product = await c.get("inventoryProducts", refId, false);
  if (product.id && product.ivaRate !== undefined && product.ivaRate !== null) {
    return { ...service, ivaRate: Number(product.ivaRate) };
  }
  return service;
}

async function billingPeriodState(c: Context, service: Row, plan: EligibleServicePeriod) {
  const period = await c.get("billingPeriods", plan.key, false);
  const periodMonth = plan.periodStart.slice(0, 7);
  const legacyMatch = service.lastBilledPeriod === periodMonth
    || service.billingFrequency === "anual" && service.lastBilledPeriod === plan.periodStart.slice(0, 4);
  let invoiceId = period.invoiceId || (legacyMatch ? service.lastBilledInvoiceId || service.saleInvoiceId : undefined);
  let invoice = invoiceId ? await c.get("billingInvoices", invoiceId, false) : {};
  if (!period.id && !invoice.id && (legacyMatch || String(service.lastBilledPeriod || "") > periodMonth)) {
    const historical = (await c.list("billingInvoices", "clientId", service.clientId)).filter(note =>
      note.documentType === "nota_venta" && note.status !== "borrador" && note.items?.some((item: Row) =>
        item.serviceId === service.id && item.periodStart === plan.periodStart && item.periodEnd === plan.periodEnd));
    invoice = historical.find(note => note.status !== "anulada") || historical[0] || {};
    invoiceId = invoice.id;
  }
  if (period.status === "cancelled" || invoice.status === "anulada") return { state: "cancelled" as const, period, invoiceId, invoice };
  return { state: period.id || invoice.id || legacyMatch ? "issued" as const : "pending" as const, period, invoiceId, invoice };
}

async function recurringPeriodEvidence(c: Context, notes: Row[], service: Row, plan: EligibleServicePeriod, cutoff: string) {
  const recorded = await billingPeriodState(c, service, plan);
  if (recorded.state === "issued" && !recorded.invoice.id) {
    return { status: "review" as const, reason: "El período figura como emitido, pero el documento vinculado no está disponible." };
  }
  if (recorded.state !== "pending") return { status: recorded.state, note: recorded.invoice };
  const historical = recurringNoteMatches(notes, service, plan, cutoff);
  const exact = historical.filter(match => match.exact);
  const active = exact.filter(match => match.note.status !== "anulada");
  if (active.length === 1) return { status: "issued" as const, note: active[0].note };
  if (active.length > 1) return { status: "review" as const, reason: "Hay varias notas vigentes con el mismo servicio y período." };
  if (exact.length) return { status: "cancelled" as const, note: exact[0].note };
  if (!historical.length) return { status: "ready" as const };
  const candidate = historical.length === 1 ? historical[0] : undefined;
  return { status: "review" as const, note: candidate?.note, candidate,
    reason: candidate ? "Posible nota previa sin vínculo al período. Verifica la cobertura antes de asociarla." : "Varias partidas pueden corresponder al período. Revisa los documentos antes de emitir." };
}

async function payCharge(c: Context, data: Row) {
  const charge=await c.get("monthlyCharges",data.chargeId), amount=checkedAmount(data.amount);
  if(charge.status==="anulado" || amount>chargeBalance(charge)) throw new HttpError(409,"El abono excede el saldo pendiente o la deuda está anulada.");
  const date=checkedDate(data.date), id=randomUUID();
  if (date > c.maxPaymentDate) throw new HttpError(400,"La fecha del cobro no puede ser futura más allá de la ventana bancaria (7 días).");
  const reference = typeof data.reference === "string" ? data.reference.trim().slice(0, 200) : "";
  const isWithholding = data.entryType === "withholding" || data.isWithholding === true;
  let withholdingMeta: Row = {};
  let movementId:string|undefined;
  if (isWithholding) {
    if (reference.length < 3) throw new HttpError(400, "Ingresa el número de comprobante de retención emitido por el cliente.");
    const irRaw = data.withholdingIrAmount === undefined || data.withholdingIrAmount === "" ? 0 : Number(data.withholdingIrAmount);
    const ivaRaw = data.withholdingIvaAmount === undefined || data.withholdingIvaAmount === "" ? 0 : Number(data.withholdingIvaAmount);
    if (!Number.isFinite(irRaw) || irRaw < 0 || !Number.isFinite(ivaRaw) || ivaRaw < 0) {
      throw new HttpError(400, "Los valores de retención de Renta e IVA deben ser números válidos mayores o iguales a cero.");
    }
    const irCents = cents(irRaw), ivaCents = cents(ivaRaw);
    if ((irCents > 0 || ivaCents > 0) && irCents + ivaCents !== amount) {
      throw new HttpError(400, "La suma de Retención Renta + Retención IVA debe coincidir con el monto total retenido.");
    }
    const auth = typeof data.withholdingAuthorization === "string" ? data.withholdingAuthorization.trim().slice(0, 60) : "";
    withholdingMeta = {
      entryType: "withholding",
      ...(irCents > 0 ? { withholdingIrAmount: money(irCents) } : {}),
      ...(ivaCents > 0 ? { withholdingIvaAmount: money(ivaCents) } : {}),
      ...(auth ? { withholdingAuthorization: auth } : {}),
    };
  } else if(data.advanceId) {
    const advance=await c.get("clientAdvances",data.advanceId);
    if(advance.clientId!==charge.clientId || advance.status==="anulado" || amount>cents(advance.remaining)) throw new HttpError(409,"Anticipo insuficiente o de otro cliente.");
    const remaining=cents(advance.remaining)-amount;
    c.put("clientAdvances",{...advance,remaining:money(remaining),status:remaining?"vigente":"aplicado",applications:[...(advance.applications||[]),{id,chargeId:charge.id,invoiceNumber:charge.invoiceNumber,amount:money(amount),date}]});
  } else {
    if(!data.bankAccountId) throw new HttpError(400,"Selecciona la cuenta de recepción, incluida caja para efectivo.");
    movementId=await c.bank(amount,data.bankAccountId,id,{date,category:"cobro_cliente",description:`Abono ${charge.invoiceNumber}`,paymentMethod:data.method||"transferencia",referenceNumber:reference,invoiceId:charge.invoiceId||null,chargeId:charge.id});
  }
  const payment={id,date,amount:money(amount),method:isWithholding ? "Retención de Cliente (SRI)" : (data.method||"transferencia"),reference,...(typeof data.notes === "string" && data.notes.trim() ? { notes: data.notes.trim().slice(0, 500) } : {}),...(!isWithholding && data.bankAccountId?{bankAccountId:data.bankAccountId}:{}),...(movementId?{movementId}:{}),...(!isWithholding && data.advanceId?{advanceId:data.advanceId}:{}),...withholdingMeta};
  const remaining=chargeBalance(charge)-amount;
  const paymentDate = validDate(charge.paymentDate) && charge.paymentDate > date ? charge.paymentDate : date;
  c.put("monthlyCharges",{...charge,paidAmount:money(cents(charge.paidAmount??(charge.status==="pagado"?charge.total:0))+amount),balanceRemaining:money(remaining),status:remaining?"parcial":"pagado",paymentDate,payments:[...(charge.payments||[]),payment]});
  c.put("payments",{...payment,clientId:charge.clientId,status:"confirmed",operationId:c.operationId});
  c.put("paymentApplications",{id,paymentId:id,chargeId:charge.id,clientId:charge.clientId,amount:money(amount),status:"applied",date});
  await c.clientBalance(charge.clientId);
  return payment;
}

function commercialFields(input: Row) {
  return Object.fromEntries(Object.entries(input).filter(([key]) =>
    !/^(sri(?!PaymentCode$)|fiscal|estadoSRI|mensajesSRI|xml|authorizationDate|numeroAutorizacion|relatedSaleId|ambiente|ultimoEnvioSRI|certificadoFirma)/i.test(key)
  ));
}

async function issueSale(c: Context, input: Row) {
  if(input.documentType!=="nota_venta") throw new HttpError(400,"Este flujo administra notas comerciales; la emisión SRI se gestiona por separado.");
  const isDraft=input.status==="borrador", date=checkedDate(input.date);
  const transferDate = saleTransferDate(input.transferenciaFecha, c.today);
  if (!["efectivo", "transferencia", "tarjeta", "credito"].includes(input.paymentMethod)) throw new HttpError(400, "Selecciona una forma de pago válida.");
  if (input.administrativePeriod !== undefined && !validDate(`${input.administrativePeriod}-01`)) throw new HttpError(400, "Selecciona un mes válido para el período de la nota.");
  const client=input.clientId==="cf-9999999999999" ? {id:input.clientId,businessName:"Consumidor Final",identificationNumber:"9999999999999"} : await c.get("clients",input.clientId);
  if(client.status==="retirado") throw new HttpError(400,"Cliente retirado.");
  const calculated=calculateLines(input.items), id=randomUUID();
  if (!canUser(c.user, "ventas", "canApplyDiscounts") && calculated.items.some(item => Number(item.discountExact ?? item.discount) > 0)) throw new HttpError(403, "No tienes permiso para aplicar descuentos.");
  if(calculated.items.some(item=>Number(item.unitPrice)===0&&!String(item.zeroPriceReason||input.notes||"").trim()))throw new HttpError(400,"Indica el motivo de la partida gratuita en las notas.");
  const configs=await c.list("sriCompanyConfig"), config=configs[0]||{};
  // Canal comercial: mostrador (venta puntual) o servicio (recurrencia).
  const saleChannel=input.saleChannel==="servicio"?"servicio":"mostrador";
  const establishment=String(input.establishment||config.establecimiento||"010").padStart(3,"0").slice(-3);
  if(!/^\d{3}$/.test(establishment)) throw new HttpError(400,"Establecimiento inválido.");
  // Si el negocio configura un punto de emisión distinto para servicios, ambos canales
  // llevan series separadas y correlativos independientes; si no, comparten uno solo.
  const servicePoint=config.puntoEmisionServicios?String(config.puntoEmisionServicios).padStart(3,"0").slice(-3):undefined;
  const emissionPoint=saleChannel==="servicio"&&servicePoint?servicePoint:String(config.puntoEmision||"001").padStart(3,"0").slice(-3);
  const series=`${establishment}-${emissionPoint}`;
  let documentNumber=`BORRADOR-${id}`;
  if(!isDraft) {
    const sequenceId=`nota_venta_${series}`, counter=await c.get("sequences",sequenceId,false);
    let last=Number(counter.value||0);
    if(!counter.id) { const existing=await c.list("billingInvoices","documentType","nota_venta"); last=Math.max(last,...existing.filter(i=>String(i.documentNumber).startsWith(series+"-")).map(i=>Number(String(i.documentNumber).split("-").pop())||0),Number(config.secuencialNotaVenta||1)-1); }
    const next=last+1;
    if(!Number.isSafeInteger(next) || next>999999999) throw new HttpError(409,"Serie agotada.");
    documentNumber=`${series}-${String(next).padStart(9,"0")}`;
    const reservation=await c.get("documentNumbers",`nota_venta_${documentNumber}`,false);
    if(reservation.id) throw new HttpError(409,"Numeración reservada; revisa la serie.");
    // Las notas administrativas admiten fechas históricas sin reutilizar números.
    // La numeración y las validaciones fiscales del SRI se gestionan por separado.
    const lastDate=String(counter.lastDate||"");
    c.put("sequences",{id:sequenceId,value:next,lastDate:date>lastDate?date:lastDate});
    c.put("documentNumbers",{id:`nota_venta_${documentNumber}`,invoiceId:id});
  }
  const immediate=input.paymentsBreakdown ? cents(input.paymentsBreakdown.efectivo||0)+cents(input.paymentsBreakdown.transferencia||0)+cents(input.paymentsBreakdown.tarjeta||0) : input.paymentMethod==="credito"?0:cents(calculated.total);
  if (input.paymentsBreakdown && ["efectivo", "transferencia", "tarjeta", "credito"].some(method => cents(input.paymentsBreakdown[method] || 0) < 0)) throw new HttpError(400, "Los importes de cada forma de pago deben ser positivos o cero.");
  if(immediate<0 || immediate>cents(calculated.total)) throw new HttpError(400,"Pago inicial inválido.");
  if(input.paymentsBreakdown && immediate+cents(input.paymentsBreakdown.credito||0)!==cents(calculated.total)) throw new HttpError(400,"La distribución del pago no coincide con el total calculado.");
  if (!isDraft && immediate < cents(calculated.total) && input.creditDueDate !== undefined && (!validDate(input.creditDueDate) || input.creditDueDate < date)) throw new HttpError(400, "El vencimiento del crédito debe ser válido y no anterior a la emisión.");
  if(client.id==="cf-9999999999999" && immediate<cents(calculated.total) && !isDraft) throw new HttpError(400,"Identifica al cliente antes de conceder crédito.");
  const invoice={...commercialFields(input),...calculated,id,documentNumber,date,saleChannel,series,claveAcceso:"",clientId:client.id,clientName:client.businessName,clientRuc:client.identificationNumber,clientEmail:client.email||"",clientPhone:client.phone||"",clientAddress:client.address||"",status:isDraft?"borrador":"registrado",emailStatus:"pendiente",kardexRegistered:false,transferenciaFecha:isDraft ? transferDate : undefined};
  for(const item of calculated.items) {
    delete item.costUnitSnapshot;
    delete item.costTotalSnapshot;
    delete item.costKindSnapshot;
    if(!item.productId) {
      if (!canUser(c.user, "ventas", "canEditPrices")) throw new HttpError(403, "Selecciona un artículo del catálogo; no tienes permiso para ingresar precios libres.");
      continue;
    }
    const product=await c.get("inventoryProducts",item.productId,false);
    if (product.id && Number.isFinite(product.baseCost) && Number(product.baseCost) >= 0) {
      item.costUnitSnapshot = Number(product.baseCost);
      item.costTotalSnapshot = money(cents(Number(item.quantity) * Number(product.baseCost)));
      item.costKindSnapshot = product.tracksStock && product.type !== "servicio" ? "inventario" : "referencia";
    }
    if(!product.id && !item.serviceId) throw new HttpError(400,"Artículo inexistente.");
    if(product.status==="inactivo" && !item.serviceId) throw new HttpError(400,"Artículo inactivo.");
    if (isDraft && item.serviceId) {
      const service = await hydrateServiceForBilling(c, await c.get("clientServices", item.serviceId));
      if (service.clientId !== client.id) throw new HttpError(400, "El servicio no pertenece al cliente.");
      if (!canUser(c.user, "ventas", "canEditPrices") && (roundUnitPrice(item.unitPrice) !== roundUnitPrice(service.customPrice ?? service.basePrice) || Number(item.ivaRate) !== Number(service.ivaRate))) throw new HttpError(403, "No tienes permiso para modificar la tarifa del servicio en el borrador.");
    }
    if (!item.serviceId && !canUser(c.user, "ventas", "canEditPrices") && (!product.id || roundUnitPrice(item.unitPrice) !== roundUnitPrice(product.salePrice) || Number(item.ivaRate) !== Number(product.ivaRate))) throw new HttpError(403, "No tienes permiso para modificar los precios del catálogo.");
    if(!isDraft&&item.serviceId){
      const service = await hydrateServiceForBilling(c, await c.get("clientServices", item.serviceId));
      if(service.clientId!==client.id||!item.periodStart||!item.periodEnd)throw new HttpError(400,"El período o servicio no pertenece al cliente.");
      const plan=planManualServicePeriod(service,Number(String(item.periodStart).slice(5,7)),Number(String(item.periodStart).slice(0,4)));
      if(!plan.eligible)throw new HttpError(409,plan.reason);
      if(plan.periodStart!==item.periodStart||plan.periodEnd!==item.periodEnd||item.quantity!==1||plan.line.productId!==item.productId)throw new HttpError(409,"El período cambió; vuelve a previsualizar el servicio.");
      if(roundUnitPrice(item.unitPrice)!==roundUnitPrice(plan.line.unitPrice)||item.ivaRate!==plan.line.ivaRate||item.discount!==0)throw new HttpError(409,"La tarifa o el impuesto cambió; vuelve a previsualizar el período.");
      const { state, period, invoiceId } = await billingPeriodState(c, service, plan);
      if(state==="issued")throw new HttpError(409,"El período ya fue emitido o requiere conciliación histórica.");
      const previousInvoiceIds = [...new Set([...(period.previousInvoiceIds || []), ...(state === "cancelled" && invoiceId ? [invoiceId] : [])])];
      c.put("billingPeriods",{id:plan.key,serviceId:service.id,clientId:client.id,periodStart:plan.periodStart,periodEnd:plan.periodEnd,invoiceId:id,status:"issued",previousInvoiceIds});
      const latest=String(service.lastBilledPeriod||"")<=plan.periodStart.slice(0,7);
      const replaceLink = !service.saleInvoiceId || (state === "cancelled" && service.saleInvoiceId === invoiceId);
      const computedNextRenewal = nextRenewalAfterPeriod(service, plan.periodEnd);
      const nextRenewalDate = String(service.nextRenewalDate || "") > computedNextRenewal ? service.nextRenewalDate : computedNextRenewal;
      const extendedContractEnd = plan.autoRenewedContractEndDate && (!service.contractEndDate || plan.autoRenewedContractEndDate > service.contractEndDate)
        ? plan.autoRenewedContractEndDate
        : undefined;
      c.put("clientServices",{...service,saleStatus:"emitida",saleInvoiceId:replaceLink?id:service.saleInvoiceId,saleDocNumber:replaceLink?documentNumber:service.saleDocNumber,...(extendedContractEnd ? { contractEndDate: extendedContractEnd } : {}),...(latest?{lastBilledPeriod:plan.periodStart.slice(0,7),lastBilledInvoiceId:id,nextRenewalDate}:{})});
    }
    if(isDraft || !product.tracksStock || product.type==="servicio") continue;
    const wh=await c.get("inventoryWarehouses",input.warehouseId), qty=Number(item.quantity), available=Number(product.stockByWarehouse?.[wh.id]||0);
    if(qty>available) throw new HttpError(409,`Stock insuficiente para ${product.name}.`);
    const stockByWarehouse={...product.stockByWarehouse,[wh.id]:available-qty}, stock=Object.values(stockByWarehouse).reduce((a:number,b)=>a+Number(b),0);
    c.put("inventoryProducts",{...product,stock,stockByWarehouse});
    c.put("inventoryKardex",{id:randomUUID(),date,productId:product.id,productName:product.name,warehouseId:wh.id,warehouseName:wh.name,type:"SALE",referenceId:id,referenceDocNumber:documentNumber,concept:`Venta ${documentNumber}`,exitQuantity:qty,exitUnitCost:product.baseCost,exitTotalCost:money(cents(qty*product.baseCost)),balanceQuantity:available-qty,balanceAverageCost:product.baseCost,balanceTotalCost:money(cents((available-qty)*product.baseCost))});
    invoice.kardexRegistered=true;
  }
  c.put("billingInvoices",invoice);
  if(!isDraft) {
    const referencePeriod = input.administrativePeriod || calculated.items.find(item => item.periodStart)?.periodStart || date;
    const charge={id:`chg-inv-${id}`,clientId:client.id,clientName:client.businessName,clientRuc:client.identificationNumber,invoiceId:id,invoiceNumber:documentNumber,saleDate:date,month:Number(referencePeriod.slice(5,7)),year:Number(referencePeriod.slice(0,4)),serviceDescription:calculated.items.map(i=>i.name).join(" + "),subtotal:calculated.subtotal,ivaAmount:calculated.ivaTotal,total:calculated.total,paidAmount:0,balanceRemaining:calculated.total,status:"pendiente",payments:[],maxPaymentDate:input.creditDueDate||date,...(input.expectedPaymentMethod?{expectedPaymentMethod:String(input.expectedPaymentMethod)}:{})};
    if (typeof input.creditNotes === "string" && input.creditNotes.trim()) Object.assign(charge, { notes: input.creditNotes.trim().slice(0, 500) });
    if (cents(charge.total) === 0) charge.status = "pagado";
    c.put("monthlyCharges",charge);
    if(immediate) {
      const methods = input.paymentsBreakdown ? ["efectivo", "transferencia", "tarjeta"].filter(method => cents(input.paymentsBreakdown[method] || 0) > 0) : [input.paymentMethod];
      for (const method of methods) {
        let bankId = input.paymentAccounts?.[method] || input.bankAccountId;
        if (method === "efectivo" && (!bankId || methods.length > 1 && !input.paymentAccounts?.efectivo)) {
          const cash=(await c.list("bankAccounts","accountType","caja_efectivo")).filter(b=>b.status==="activa");
          if(cash.length===1)bankId=cash[0].id;
          else if(methods.length>1)throw new HttpError(400,"Para combinar efectivo con otros pagos, configura una caja de efectivo activa o selecciona su cuenta.");
        }
        await payCharge(c,{chargeId:charge.id,amount:money(input.paymentsBreakdown ? cents(input.paymentsBreakdown[method]) : immediate),method,bankAccountId:bankId,
          date: method === "transferencia" && transferDate ? transferDate : date,
          reference:method==="transferencia"?input.transferenciaRef:method==="tarjeta"?input.tarjetaRef:undefined});
      }
    }
    else await c.clientBalance(client.id);
  }
  return invoice;
}

async function releaseApplication(c:Context,charge:Row,payment:Row) {
  if (payment.entryType === "withholding") {
    const application=await c.get("paymentApplications",payment.id,false);
    c.put("paymentApplications",{...application,id:payment.id,paymentId:payment.id,chargeId:charge.id,clientId:charge.clientId,amount:payment.amount,status:"reversed",reversedAt:new Date().toISOString()});
    return;
  }
  const advance=payment.advanceId?await c.get("clientAdvances",payment.advanceId):null;
  if(advance) {
    if(advance.clientId!==charge.clientId)throw new HttpError(409,"Aplicación histórica de otro cliente.");
    const applications=advance.applications||[],matches=applications.map((a:Row,index:number)=>({a,index})).filter(({a}:Row)=>a.status!=="reversed"&&(a.id===payment.id||!a.id&&a.chargeId===charge.id&&cents(a.amount)===cents(payment.amount)));
    if(matches.length!==1)throw new HttpError(409,"La aplicación histórica requiere conciliación antes de revertirse.");
    c.put("clientAdvances",{...advance,remaining:money(cents(advance.remaining)+cents(payment.amount)),status:"vigente",applications:applications.map((a:Row,index:number)=>index===matches[0].index?{...a,status:"reversed"}:a)});
  } else c.put("clientAdvances",{id:`released-${payment.id}`,clientId:charge.clientId,clientName:charge.clientName,clientRuc:charge.clientRuc,date:getEcuadorDate(),amount:payment.amount,remaining:payment.amount,status:"vigente",method:payment.method,bankAccountId:payment.bankAccountId||null,sourcePaymentId:payment.id,sourceChargeId:charge.id,applications:[],notes:"Aplicación revertida; dinero conservado en banco."});
  const application=await c.get("paymentApplications",payment.id,false);
  c.put("paymentApplications",{...application,id:payment.id,paymentId:payment.id,chargeId:charge.id,clientId:charge.clientId,amount:payment.amount,status:"reversed",reversedAt:new Date().toISOString()});
}

async function cancelCharge(c: Context, id: string) {
  const charge=await c.get("monthlyCharges",id);
  if(charge.status==="anulado") return charge;
  // Preserve all received money. Unapply it into an identified customer credit.
  const payments=(charge.payments||[]).filter((p:Row)=>p.status!=="reversed"), allocated=payments.reduce((s:number,p:Row)=>s+cents(p.amount),0);
  if(allocated!==cents(charge.paidAmount??(charge.status==="pagado"?charge.total:0))) throw new HttpError(409,"Pagos históricos sin detalle; concilia antes de anular.");
  for(const payment of payments) {
    await releaseApplication(c,charge,payment);
  }
  const updated={...charge,status:"anulado",balanceRemaining:0,paidAmount:0,historicalPaidAmount:charge.paidAmount||0,payments:(charge.payments||[]).map((p:Row)=>({...p,status:"reversed"})),cancelledAt:new Date().toISOString()};
  c.put("monthlyCharges",updated); await c.clientBalance(charge.clientId); return updated;
}

async function cancelSalePeriods(c: Context, invoice: Row) {
  const periods = new Map((await c.list("billingPeriods", "invoiceId", invoice.id)).map(period => [period.id, period]));
  for (const item of invoice.items || []) {
    if (!item.serviceId || !validDate(item.periodStart) || !validDate(item.periodEnd)) continue;
    const id = `${item.serviceId}_${item.periodStart}_${item.periodEnd}`;
    if (periods.has(id)) continue;
    const period = await c.get("billingPeriods", id, false);
    if (period.invoiceId && period.invoiceId !== invoice.id) continue;
    periods.set(id, { ...period, id, serviceId: item.serviceId, clientId: invoice.clientId,
      periodStart: item.periodStart, periodEnd: item.periodEnd, invoiceId: invoice.id });
  }
  for (const period of periods.values()) {
    const service = await c.get("clientServices", period.serviceId, false);
    c.put("billingPeriods", { ...period, status: "cancelled" });
    if (!service.id || service.clientId !== invoice.clientId) continue;
    if (service.lastBilledInvoiceId !== invoice.id && service.saleInvoiceId !== invoice.id) continue;
    const remaining = (await c.list("billingPeriods", "serviceId", service.id))
      .filter(row => row.status === "issued" && row.invoiceId && row.invoiceId !== invoice.id && validDate(row.periodStart))
      .sort((a, b) => b.periodStart.localeCompare(a.periodStart));
    let latest: Row | undefined;
    let latestPeriod: Row | undefined;
    for (const row of remaining) {
      const document = await c.get("billingInvoices", row.invoiceId, false);
      if (document.id && document.status !== "anulada") {
        latest = document;
        latestPeriod = row;
        break;
      }
    }
    let rolledBackRenewal: string | undefined = service.nextRenewalDate;
    if (service.lastBilledInvoiceId === invoice.id) {
      if (latestPeriod?.periodEnd && validDate(latestPeriod.periodEnd)) {
        rolledBackRenewal = nextRenewalAfterPeriod(service, latestPeriod.periodEnd);
      } else {
        const initial = initialServicePeriod(service);
        rolledBackRenewal = initial.eligible ? resolveInitialRenewalDate(service, initial.periodEnd, c.today) : period.periodStart;
      }
    }
    c.put("clientServices", { ...service,
      ...(service.lastBilledInvoiceId === invoice.id ? { lastBilledInvoiceId: latest?.id, lastBilledPeriod: latestPeriod?.periodStart.slice(0, 7), nextRenewalDate: rolledBackRenewal } : {}),
      ...(service.saleInvoiceId === invoice.id ? { saleInvoiceId: latest?.id, saleDocNumber: latest?.documentNumber, saleStatus: latest ? "emitida" : "pendiente_venta" } : {}),
    });
  }
}

async function issueRecurringSale(c: Context, clientId: string, plans: EligibleServicePeriod[], expectedPaymentMethod?: string, emissionDate = c.today) {
  return issueSale(c, { documentType: "nota_venta", status: "registrado", clientId, date: emissionDate,
    items: plans.map(plan => plan.line), saleChannel: "servicio", paymentMethod: "credito",
    creditDueDate: paymentDueOnIssue(plans, emissionDate), expectedPaymentMethod, recurring: true });
}

async function execute(c:Context, action:CommercialCommand["action"], data:Row):Promise<any> {
  switch(action) {
    case "reverseApplication": {
      const charge=await c.get("monthlyCharges",data.chargeId),payment=(charge.payments||[]).find((p:Row)=>p.id===data.paymentId);
      if(!payment)throw new HttpError(404,"Abono inexistente.");
      if(payment.status==="reversed"||charge.status==="anulado")return payment.id;
      const paid=cents(charge.paidAmount||0)-cents(payment.amount);
      if(paid<0)throw new HttpError(409,"Historial de abonos inconsistente.");
      await releaseApplication(c,charge,payment);
      c.put("monthlyCharges",{...charge,paidAmount:money(paid),balanceRemaining:money(cents(charge.total)-paid),status:paid?"parcial":"pendiente",payments:charge.payments.map((p:Row)=>p.id===payment.id?{...p,status:"reversed",reversedAt:new Date().toISOString()}:p)});
      await c.clientBalance(charge.clientId);return payment.id;
    }
    case "expense": {
      const input = await expenseInput(c, data), id = randomUUID();
      const reference = input.invoiceNumber ? { referenceNumber: input.invoiceNumber } : {};
      const movementId=await c.bank(-cents(input.amount),input.bankAccountId,id,{date:input.expenseDate,category:input.category,description:input.description,paymentMethod:input.paymentMethod,expenseId:id,...reference});
      const expense={...input,id,movementId,status:"registrado"};
      c.put("expenses",expense);return expense;
    }
    case "editExpense":
    case "deleteExpense": {
      const old = await c.get("expenses", data.id);
      if (old.status === "anulado") {
        if (action === "deleteExpense") return old;
        throw new HttpError(409, "El gasto ya fue eliminado. Actualiza el listado.");
      }
      if (data.expectedVersion !== undefined && data.expectedVersion !== (old.version || 0)) {
        throw new HttpError(409, "Otro usuario modificó este gasto. Actualiza el listado antes de continuar.");
      }
      const movement = await expenseMovement(c, old);
      const bank = await c.get("bankAccounts", old.bankAccountId);
      const restored = cents(bank.currentBalance) + cents(old.amount);
      if (action === "deleteExpense") {
        const cancellation = { status: "anulado", cancelledAt: new Date().toISOString(), cancelledBy: c.user.uid };
        c.put("bankAccounts", { ...bank, currentBalance: money(restored) });
        c.put("financialMovements", { ...movement, ...cancellation });
        const expense = { ...old, ...cancellation };
        c.put("expenses", expense);
        return expense;
      }
      const input = await expenseInput(c, data, old);
      const sameAccount = input.bankAccountId === bank.id;
      const destination = sameAccount ? bank : await c.get("bankAccounts", input.bankAccountId);
      if (destination.status !== "activa" && (!sameAccount || cents(input.amount) !== cents(old.amount))) {
        throw new HttpError(400, "Selecciona una cuenta de salida activa.");
      }
      const balance = (sameAccount ? restored : cents(destination.currentBalance)) - cents(input.amount);
      if (balance < 0 && !destination.allowOverdraft) throw new HttpError(409, "Saldo insuficiente en la cuenta de salida.");
      if (!sameAccount) c.put("bankAccounts", { ...bank, currentBalance: money(restored) });
      c.put("bankAccounts", { ...destination, currentBalance: money(balance) });
      c.put("financialMovements", { ...movement, bankAccountId: destination.id, bankAccountName: destination.bankName,
        amount: input.amount, date: input.expenseDate, category: input.category, description: input.description,
        paymentMethod: input.paymentMethod, referenceNumber: input.invoiceNumber || "" });
      const expense = { ...old, ...input, status: "registrado" };
      c.put("expenses", expense);
      return expense;
    }
    case "startRun": {
      if(!Array.isArray(data.units)||!data.units.length||data.units.length>100)throw new HttpError(400,"Selecciona entre 1 y 100 clientes por lote.");
      const units=data.units.map((unit:Row,index:number)=>({index,input:unit,status:"pending"})),id=randomUUID();
      const run={id,actorId:c.user.uid,status:"pending",units,createdAt:new Date().toISOString()};c.put("billingRuns",run);return run;
    }
    case "processRun": {
      const run=await c.get("billingRuns",data.id);
      if(run.actorId!==c.user.uid&&c.user.role!=="superadmin")throw new HttpError(403,"Lote de otro operador.");
      if(!Number.isInteger(data.index)||!run.units[data.index])throw new HttpError(400,"Unidad de lote inválida.");
      const unit=run.units[data.index];if(unit.status==="completed")return unit;
      let outcome;
      try { const invoice=await execute(c,"recur",unit.input);outcome={...unit,status:"completed",invoiceId:invoice.id,documentNumber:invoice.documentNumber,total:invoice.total}; }
      catch(error) {
        c.writes.clear();
        outcome={...unit,status:"failed",error:error instanceof Error?error.message:"No se pudo emitir."};
      }
      const units=run.units.map((value:Row,index:number)=>index===data.index?outcome:value);
      c.put("billingRuns",{...run,units,status:units.every((value:Row)=>value.status==="completed")?"completed":units.some((value:Row)=>value.status==="failed")?"needs_attention":"running"});return outcome;
    }
    case "createBank": {
      const id=randomUUID(),balance=cents(data.initialBalance??0);
      const bank=schemas.bankAccounts.parse({...data,id,currentBalance:money(balance),initialBalance:money(balance)});
      c.put("bankAccounts",bank);return bank;
    }
    case "editBank": {
      const bank=await c.get("bankAccounts",data.id),{bankName,accountNumber,accountType,status}=data;
      if(data.currentBalance!==undefined||data.initialBalance!==undefined)throw new HttpError(400,"El saldo se cambia con un ajuste identificado.");
      const changes=Object.fromEntries(Object.entries({bankName,accountNumber,accountType,status}).filter(([,value])=>value!==undefined));
      const updated=schemas.bankAccounts.parse({...bank,...changes});c.put("bankAccounts",updated);return updated;
    }
    case "adjustBank": {
      if(!String(data.reason||"").trim())throw new HttpError(400,"Motivo de ajuste requerido.");
      return c.bank(cents(data.delta),data.bankAccountId,randomUUID(),{date:getEcuadorDate(),category:"ajuste_conciliacion",description:data.reason,paymentMethod:"transferencia"});
    }
    case "manualCharge": {
      const client=await c.get("clients",data.clientId),id=randomUUID();
      if(data.invoiceId)throw new HttpError(400,"La deuda de una venta se genera al emitirla.");
      const amount=checkedAmount(data.total),charge=schemas.monthlyCharges.parse({...data,id,total:money(amount),clientName:client.businessName,clientRuc:client.identificationNumber,paidAmount:0,balanceRemaining:money(amount),status:"pendiente",payments:[],origin:"manual"});
      c.put("monthlyCharges",charge);await c.clientBalance(client.id);return charge;
    }
    case "createProduct": {
      const id=randomUUID(),input=schemas.inventoryProducts.parse({...data,id,stock:0}),stocks=data.stockByWarehouse||{};
      if (input.type === "servicio" && !canViewServicePrices(c.user)) throw new HttpError(403, "La creación de servicios requiere acceso a sus valores.");
      if(!["producto","servicio","combo"].includes(input.type))throw new HttpError(400,"Tipo de artículo inválido.");
      if((await c.list("inventoryProducts","sku",input.sku)).length)throw new HttpError(409,"SKU ya registrado.");
      if(input.categoryId) {const category=await c.get("inventoryCategories",input.categoryId);if(category.itemType!=="ambos"&&category.itemType!==input.type)throw new HttpError(400,"Categoría incompatible.");input.categoryName=category.name;}
      const product={...input,tracksStock:input.type==="servicio"?false:!!input.tracksStock,stock:0,stockByWarehouse:{},salePriceConIva:money(cents(Number(input.salePrice)*(1+Number(input.ivaRate)/100)))};
      c.put("inventoryProducts",product);
      if(product.tracksStock)for(const [whId,value] of Object.entries(stocks)){const qty=Number(value);if(qty<0||!Number.isFinite(qty))throw new HttpError(400,"Stock inicial inválido.");if(qty)await c.stock(id,whId,qty,Number(input.baseCost),"POSITIVE_ADJUSTMENT",id,"APERTURA","Apertura de inventario");}
      return c.writes.get("inventoryProducts/"+id);
    }
    case "editProduct": {
      const old=await c.get("inventoryProducts",data.id),updated=schemas.inventoryProducts.parse({...old,...data});
      if (updated.status !== old.status && updated.status === "inactivo" && !canUser(c.user,"inventarios","canDeleteItems")) throw new HttpError(403,"No tienes permiso para retirar artículos del catálogo.");
      if (old.type === "servicio" && !canViewServicePrices(c.user)
        && servicePriceFields.inventoryProducts.some(key => key in data && data[key] !== old[key])) {
        throw new HttpError(403, "No tienes permiso para cambiar los valores del servicio.");
      }
      if (!canUser(c.user, "inventarios", "canChangePrices") && ["salePrice", "salePriceConIva", "ivaRate"].some(key => key in data && Number(data[key]) !== Number(old[key]))) throw new HttpError(403, "No tienes permiso para cambiar precios del catálogo.");
      if(updated.stock!==old.stock||JSON.stringify(updated.stockByWarehouse)!==JSON.stringify(old.stockByWarehouse)||updated.baseCost!==old.baseCost)throw new HttpError(400,"Utiliza ajustes de inventario para cambiar existencias o valoración.");
      if(updated.type!==old.type||updated.tracksStock!==old.tracksStock)throw new HttpError(400,"No cambies el control de existencias de un artículo registrado; crea otro artículo.");
      if(updated.sku!==old.sku&&(await c.list("inventoryProducts","sku",updated.sku)).length)throw new HttpError(409,"SKU ya registrado.");
      if(updated.categoryId){const category=await c.get("inventoryCategories",updated.categoryId);if(category.itemType!=="ambos"&&category.itemType!==updated.type)throw new HttpError(400,"Categoría incompatible.");updated.categoryName=category.name;}
      updated.salePriceConIva=money(cents(updated.salePrice*(1+Number(updated.ivaRate)/100)));c.put("inventoryProducts",updated);return updated;
    }
    case "inventoryTransfer": {
      if(data.originWarehouseId===data.destWarehouseId)throw new HttpError(400,"Selecciona bodegas distintas.");
      const product=await c.get("inventoryProducts",data.productId),qty=Number(data.quantity),id=randomUUID(),number="TRF-"+id;
      if(qty<=0)throw new HttpError(400,"Cantidad inválida.");
      await c.stock(product.id,data.originWarehouseId,-qty,product.baseCost,"TRANSFER_OUT",id,number,data.reason||"Transferencia");
      await c.stock(product.id,data.destWarehouseId,qty,product.baseCost,"TRANSFER_IN",id,number,data.reason||"Transferencia");
      c.put("inventoryTransfers",{...data,id,transferNumber:number,date:getEcuadorDate(),productName:product.name,unitCost:product.baseCost,totalCost:money(cents(qty*product.baseCost)),status:"completada"});return id;
    }
    case "inventoryAdjustment": {
      if(!String(data.concept||"").trim()||!data.items?.length)throw new HttpError(400,"Motivo y partidas requeridos.");
      const id=randomUUID(),number="ADJ-"+id;
      for(const item of data.items){const product=await c.get("inventoryProducts",item.productId),qty=Number(item.quantity);if(qty<=0)throw new HttpError(400,"Cantidad inválida.");await c.stock(product.id,data.warehouseId,item.type==="egreso"?-qty:qty,item.type==="egreso"?product.baseCost:Number(item.unitCost??product.baseCost),item.type==="egreso"?"NEGATIVE_ADJUSTMENT":"POSITIVE_ADJUSTMENT",id,number,data.concept);}
      c.put("inventoryAdjustments",{...data,id,adjustmentNumber:number,date:getEcuadorDate(),responsibleUser:c.user.uid});return id;
    }
    case "supplierCredit":
    case "supplierDebit": {
      const invoice=await c.get("purchaseInvoices",data.purchaseInvoiceId), amount=checkedAmount(data.total),id=randomUUID();
      assertPurchaseActive(invoice);
      if(data.supplierId!==invoice.supplierId)throw new HttpError(400,"El proveedor no corresponde a la compra.");
      const delta=action==="supplierCredit"?-amount:amount,remaining=cents(invoice.balanceRemaining)+delta;
      if(remaining<0)c.put("supplierCredits",{id:`credit-${id}`,supplierId:invoice.supplierId,sourceNoteId:id,amount:money(-remaining),remaining:money(-remaining),status:"available"});
      if(action==="supplierCredit"&&data.reason==="devolucion_mercaderia") {
        if(!data.items?.length)throw new HttpError(400,"Selecciona las partidas devueltas.");
        const receipts=await c.list("inventoryKardex","referenceId",invoice.id);
        const previousNotes=await c.list("supplierCreditNotes","purchaseInvoiceId",invoice.id),currentReturns=new Map<string,number>();
        for(const item of data.items){
          const key=item.productId+"/"+item.warehouseId,matches=receipts.filter(r=>r.type==="PURCHASE_RECEIPT"&&r.productId===item.productId&&r.warehouseId===item.warehouseId),received=matches.reduce((sum,r)=>sum+Number(r.entryQuantity),0),value=matches.reduce((sum,r)=>sum+Number(r.entryTotalCost),0);
          const returned=previousNotes.flatMap(note=>note.items||[]).filter((r:Row)=>r.productId===item.productId&&r.warehouseId===item.warehouseId).reduce((sum:number,r:Row)=>sum+Number(r.quantity),0)+(currentReturns.get(key)||0);
          if(Number(item.quantity)<=0||Number(item.quantity)>received-returned)throw new HttpError(400,"Devolución sin recepción suficiente.");
          currentReturns.set(key,(currentReturns.get(key)||0)+Number(item.quantity));
          await c.stock(item.productId,item.warehouseId,-Number(item.quantity),value/received,"SUPPLIER_RETURN",id,data.documentNumber,data.reason);
        }
      }
      c.put("purchaseInvoices",{...invoice,balanceRemaining:money(Math.max(0,remaining)),adjustmentTotal:money(cents(invoice.adjustmentTotal||0)+delta),paymentStatus:remaining<=0?"pagado":cents(invoice.paidAmount||0)>0?"abono_parcial":"pendiente"});
      const note={...data,id,createdAt:new Date().toISOString()};c.put(action==="supplierCredit"?"supplierCreditNotes":"supplierDebitNotes",note);return note;
    }
    case "createClient": {
      const input=schemas.clients.parse(data.client), id=randomUUID();
      input.identificationNumber=String(input.identificationNumber).replace(/\s/g,"").toUpperCase();
      const key=digest([input.identificationType,String(input.identificationNumber).replace(/\s/g,"").toUpperCase()]);
      if((await c.get("identifications",key,false)).id || (await c.list("clients")).some(client=>client.identificationType===input.identificationType&&String(client.identificationNumber).replace(/\s/g,"").toUpperCase()===input.identificationNumber)) throw new HttpError(409,"Ya existe un cliente con esa identificación.");
      const client={...input,id,currentBalance:0,totalActiveServices:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
      c.put("clients",client); c.put("identifications",{id:key,clientId:id});
      if(data.service) await execute(c,"assignService",{...data.service,clientId:id});
      return c.writes.get("clients/"+id);
    }
    case "assignService":
    case "editService": {
      const old=action==="editService"?await c.get("clientServices",data.id):{}, source={...old,...data};
      if (!canViewServicePrices(c.user) && action === "assignService") {
        throw new HttpError(403, "La asignación comercial de servicios requiere acceso a sus valores.");
      }
      if (action === "editService" && (!canViewServicePrices(c.user) || !canUser(c.user, "clientes", "canEditServicePrices"))
        && servicePriceFields.clientServices.some(key => key in data && data[key] !== old[key])) {
        throw new HttpError(403, "No tienes permiso para cambiar los valores del servicio.");
      }
      const client=await c.get("clients",source.clientId);
      if(client.status==="retirado")throw new HttpError(400,"Cliente retirado.");
      const product=await c.get("inventoryProducts",String(source.inventoryProductId||source.planId),false), plan=await c.get("plans",String(source.planId),false);
      const catalogChanged = action === "assignService"
        || String(source.inventoryProductId || "") !== String(old.inventoryProductId || "")
        || String(source.planId || "") !== String(old.planId || "");
      if(!plan.id&&(!product.id||product.type!=="servicio"||(catalogChanged&&product.status==="inactivo"))) throw new HttpError(400,"Selecciona un servicio o plan vigente del catálogo.");
      if(source.nodeId) await c.get("nodes",source.nodeId);
      const price=source.customPrice??product.salePrice??plan.defaultPrice;
      const rate=source.ivaRate??product.ivaRate;
      if(rate===undefined) throw new HttpError(400,"Configura el impuesto del servicio.");
      const { emitFirstInvoice: _emitFirstInvoice, ...serviceFields } = source;
      const service=schemas.clientServices.parse({...serviceFields,id:old.id||randomUUID(),customPrice:price,basePrice:source.basePrice??product.salePrice??plan.defaultPrice,ivaRate:rate,planName:String(source.planName||"").trim()||product.name||plan.name,inventoryProductId:product.id||null,
        billingPeriodStartDate: source.billingPeriodStartDate ?? serviceBillingStart(old) ?? serviceBillingStart(source) ?? getEcuadorDate(),
        saleStatus: old.saleStatus || (old.saleInvoiceId || old.saleDocNumber ? "emitida" : "pendiente_venta"), saleInvoiceId: old.saleInvoiceId, saleDocNumber: old.saleDocNumber,
        lastBilledPeriod: old.lastBilledPeriod, lastBilledInvoiceId: old.lastBilledInvoiceId, excludedBillingMonths: old.excludedBillingMonths,
        status:source.status||"activo",billingType:source.billingType||"pospago",billingFrequency:source.billingFrequency||"mensual",cycleAnchor:source.cycleAnchor||"aniversario",
        contractStartDate:source.contractStartDate||source.installationDate||getEcuadorDate(),contractEndDate:source.contractDuration==="indefinido"?undefined:(source.contractEndDate||undefined),installationDate:source.installationDate||getEcuadorDate(),nodeId:source.nodeId||"",nodeName:source.nodeName||"Sin configurar",ipv4Address:source.ipv4Address||"",pppoeUser:source.pppoeUser||""});
      if(cents(price)===0&&!source.zeroPriceReason)throw new HttpError(400,"Registra el motivo de gratuidad.");
      if(!validDate(service.contractStartDate)||service.contractEndDate&&!validDate(service.contractEndDate)||service.contractEndDate&&service.contractEndDate<service.contractStartDate)throw new HttpError(400,"Vigencia inválida.");
      if (service.billingPeriodStartDate < service.contractStartDate || service.contractEndDate && service.billingPeriodStartDate > service.contractEndDate) {
        throw new HttpError(400, "El inicio del período debe estar dentro de la vigencia del contrato.");
      }
      const firstPeriod = initialServicePeriod(service);
      const scheduleChanged = action === "assignService" || service.billingPeriodStartDate !== serviceBillingStart(old)
        || ["billingFrequency", "billingType", "cycleAnchor", "firstPeriodPolicy"].some(key => service[key] !== old[key]);
      if (scheduleChanged) {
        const validation = initialServicePeriod({ ...service, status: "activo", isBillableInCurrentCycle: true, excludedBillingMonths: [] });
        if (!validation.eligible) throw new HttpError(400, validation.reason);
      }
      if (old.lastBilledInvoiceId && service.billingPeriodStartDate !== serviceBillingStart(old)) {
        const lastInvoice = await c.get("billingInvoices", old.lastBilledInvoiceId, false);
        const overlapping = lastInvoice.status !== "anulada" && lastInvoice.items?.some((item: Row) =>
          item.serviceId === old.id && item.periodEnd > service.billingPeriodStartDate);
        if (overlapping) throw new HttpError(409, "El nuevo inicio se cruza con un período ya emitido. Elige una fecha posterior al último período facturado.");
      }
      if (scheduleChanged && !old.lastBilledPeriod && firstPeriod.eligible) {
        service.nextRenewalDate = resolveInitialRenewalDate(service, firstPeriod.periodEnd, c.today);
      }
      if(service.billingDay && (!Number.isInteger(service.billingDay)||service.billingDay<1||service.billingDay>31))throw new HttpError(400,"Día de cobro inválido.");
      const services=await c.list("clientServices","clientId",client.id);
      c.put("clientServices",service);
      c.put("clients",{...client,totalActiveServices:services.filter(s=>s.id!==service.id&&s.status==="activo").length+(service.status==="activo"?1:0)});
      return service;
    }
    case "setServiceBillingExclusion": {
      if (typeof data.period !== "string" || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(data.period) || typeof data.excluded !== "boolean") {
        throw new HttpError(400, "Indica un mes de facturación válido.");
      }
      const service = await c.get("clientServices", data.id);
      if (service.status !== "activo") throw new HttpError(409, "Activa el servicio antes de cambiar su facturabilidad.");
      const months = new Set<string>(Array.isArray(service.excludedBillingMonths) ? service.excludedBillingMonths : []);
      if (data.excluded) months.add(data.period);
      else months.delete(data.period);
      const updated = { ...service, excludedBillingMonths: [...months].sort(),
        ...(!data.excluded && service.isBillableInCurrentCycle === false ? { isBillableInCurrentCycle: true, nonBillableReason: "" } : {}) };
      c.put("clientServices", updated);
      return { id: service.id, period: data.period, excluded: data.excluded };
    }
    case "issueSale": return issueSale(c,data);
    case "convertQuote": {
      const quoteId = typeof data.quoteId === "string" ? data.quoteId : "";
      const quote = await c.get("billingQuotes", quoteId, false);
      if (!quote.id) throw new HttpError(404, "Cotización no encontrada.");
      if (quote.status === "facturada" || quote.invoiceId || quote.invoiceNumber) {
        throw new HttpError(409, "La cotización ya fue convertida.");
      }
      if (!Array.isArray(quote.items) || !quote.items.length) throw new HttpError(400, "La cotización no tiene partidas para convertir.");

      const notes = `Nota de Venta desde Cotización ${quote.quoteNumber}. ${quote.notes || ""}`;
      // Las conversiones anteriores guardaban este texto antes de actualizar la cotización.
      const legacy = (await c.list("billingInvoices", "notes", notes)).find(invoice =>
        invoice.documentType === "nota_venta" && !["anulada", "borrador"].includes(invoice.status) && invoice.clientId === quote.clientId
        && (!quote.createdAt || !invoice.createdAt || invoice.createdAt >= quote.createdAt));
      if (legacy) throw new HttpError(409, `La cotización ya fue convertida en la nota ${legacy.documentNumber}.`);

      const warehouseId = typeof data.warehouseId === "string" ? data.warehouseId : "";
      const warehouse = warehouseId ? await c.get("inventoryWarehouses", warehouseId) : undefined;
      if (warehouse?.status === "inactivo") throw new HttpError(400, "Selecciona una bodega activa.");
      const { paymentMethod } = data;
      const clientRuc = String(quote.clientRuc || "");
      const invoice = await issueSale(c, {
        clientId: quote.clientId,
        tipoIdentificacion: clientRuc === "9999999999999" ? "07" : clientRuc.length === 13 ? "04" : "05",
        documentType: "nota_venta",
        date: c.today,
        time: new Date().toLocaleTimeString("es-EC", { timeZone: "America/Guayaquil", hour: "2-digit", minute: "2-digit" }),
        items: quote.items.map((item: Row) => ({
          ...item,
          productId: /^custom-\d+$/.test(item?.productId) ? "" : item?.productId,
          warehouseId: warehouse?.id || item?.warehouseId,
        })),
        paymentMethod,
        bankAccountId: paymentMethod !== "credito" && typeof data.bankAccountId === "string" ? data.bankAccountId : undefined,
        creditDueDate: paymentMethod === "credito" ? data.creditDueDate : undefined,
        sriPaymentCode: paymentMethod === "efectivo" ? "01" : paymentMethod === "tarjeta" ? "19" : "20",
        warehouseId,
        warehouseName: warehouse?.name || "",
        notes,
      });
      if (data.expectedTotal !== undefined && cents(data.expectedTotal) !== cents(invoice.total)) {
        throw new HttpError(409, "El total de la cotización cambió. Vuelve a abrirla antes de convertirla.");
      }
      c.put("billingQuotes", {
        ...quote,
        status: "facturada",
        invoicedAt: new Date().toISOString(),
        invoiceId: invoice.id,
        invoiceNumber: invoice.documentNumber,
      });
      return invoice;
    }
    case "editSale": {
      const old=await c.get("billingInvoices",data.id),changes=commercialFields(data.updates||{});
      if(old.documentType!=="nota_venta"||old.status==="anulada")throw new HttpError(409,"Documento no editable.");
      if(old.sriInvoiceId) throw new HttpError(409,"La nota de venta tiene una factura SRI vinculada.");
      if(changes.documentType && changes.documentType !== old.documentType || changes.claveAcceso) throw new HttpError(400,"El tipo y la clave del documento se conservan.");
      if(changes.documentNumber&&changes.documentNumber!==old.documentNumber)throw new HttpError(400,"La numeración emitida no se modifica.");
      const calculated=calculateLines(changes.items||old.items);
      if (changes.items && old.status !== "borrador") {
        const links = await c.list("billingPeriods", "invoiceId", old.id);
        for (const link of links) {
          if (link.status !== "issued" || !Number.isInteger(link.legacyItemIndex)) continue;
          const prior = old.items[link.legacyItemIndex], next = calculated.items[link.legacyItemIndex];
          if (!prior || !next || ["id", "serviceId", "productId", "sku", "name", "periodStart", "periodEnd"].some(field => prior[field] !== next[field])) {
            throw new HttpError(409, "La partida está vinculada a un período recurrente. Para sustituirla, anula la nota y registra la operación correcta.");
          }
        }
      }
      if (!canUser(c.user, "ventas", "canApplyDiscounts") && calculated.items.some(item => { const previous = old.items.find((line: Row) => line.id === item.id); return Number(item.discountExact ?? item.discount) !== Number(previous?.discountExact ?? previous?.discount ?? 0); })) throw new HttpError(403, "No tienes permiso para cambiar descuentos.");
      for (const item of calculated.items) {
        delete item.costUnitSnapshot; delete item.costTotalSnapshot; delete item.costKindSnapshot;
        const previous = old.items.find((line: Row) => line.id === item.id && line.productId === item.productId);
        const product = item.productId ? await c.get("inventoryProducts", item.productId, false) : {};
        if (item.productId && !product.id && !item.serviceId) throw new HttpError(400, "Artículo inexistente.");
        if (product.status === "inactivo" && !previous) throw new HttpError(400, "Artículo inactivo.");
        const service = item.serviceId ? await c.get("clientServices", item.serviceId) : undefined;
        if (service && service.clientId !== (changes.clientId || old.clientId)) throw new HttpError(400, "El servicio no pertenece al cliente.");
        const cost = previous?.costUnitSnapshot ?? (previous && old.status !== "borrador" ? undefined : product.baseCost);
        if (Number.isFinite(cost) && Number(cost) >= 0) {
          item.costUnitSnapshot = Number(cost);
          item.costTotalSnapshot = money(cents(Number(item.quantity) * Number(cost)));
          item.costKindSnapshot = previous?.costKindSnapshot || (product.tracksStock && product.type !== "servicio" ? "inventario" : "referencia");
        }
      }
      if(old.status==="borrador") {
        if(changes.status&&changes.status!=="borrador") { const emitted=await issueSale(c,{...old,...changes,...calculated,documentType:"nota_venta",status:"registrado"});c.put("billingInvoices",{...old,status:"anulada",convertedToInvoiceId:emitted.id});return emitted; }
        const transferDate = changes.transferenciaFecha === undefined ? old.transferenciaFecha : saleTransferDate(changes.transferenciaFecha, c.today);
        const updated={...old,...changes,...calculated,transferenciaFecha:transferDate};c.put("billingInvoices",updated);return updated;
      }
      if(changes.clientId&&changes.clientId!==old.clientId||changes.date&&changes.date!==old.date)throw new HttpError(409,"Cliente y fecha de una venta emitida se conservan. Anula y registra la operación correcta.");
      if(changes.paymentMethod&&changes.paymentMethod!==old.paymentMethod||changes.bankAccountId&&changes.bankAccountId!==old.bankAccountId)throw new HttpError(409,"Administra pagos y cuentas desde Cobranzas.");
      if (changes.transferenciaFecha !== undefined) throw new HttpError(409, "Corrige la fecha del cobro desde Reportes → Pagos recibidos.");
      const charges=await c.list("monthlyCharges","invoiceId",old.id);
      if(charges.length!==1||charges[0].clientId!==old.clientId)throw new HttpError(409,"La venta requiere conciliación de cartera.");
      const charge=charges[0],paid=cents(charge.paidAmount||0),remaining=cents(calculated.total)-paid;
      if(remaining<0)throw new HttpError(409,"El total ajustado es menor que lo aplicado; libera el excedente mediante anulación y saldo a favor.");
      const whOld=old.warehouseId,whNew=changes.warehouseId||whOld;
      const ids=[...new Set([...old.items,...calculated.items].map((i:Row)=>i.productId).filter(Boolean))];
      for(const productId of ids) {
        const product=await c.get("inventoryProducts",productId,false);if(!product.id||!product.tracksStock||product.type==="servicio")continue;
        const oldQty=old.items.filter((i:Row)=>i.productId===productId).reduce((sum:number,i:Row)=>sum+Number(i.quantity),0),newQty=calculated.items.filter(i=>i.productId===productId).reduce((sum,i)=>sum+Number(i.quantity),0);
        if(whOld!==whNew){if(oldQty)await c.stock(productId,whOld,oldQty,product.baseCost,"CUSTOMER_RETURN",old.id,old.documentNumber,"Cambio de bodega");if(newQty)await c.stock(productId,whNew,-newQty,product.baseCost,"SALE",old.id,old.documentNumber,"Cambio de bodega");}
        else if(newQty!==oldQty)await c.stock(productId,whOld,oldQty-newQty,product.baseCost,newQty>oldQty?"SALE":"CUSTOMER_RETURN",old.id,old.documentNumber,"Ajuste de partidas");
      }
      const updated={...old,...changes,...calculated,id:old.id,documentNumber:old.documentNumber,status:old.status};
      c.put("billingInvoices",updated);c.put("monthlyCharges",{...charge,total:calculated.total,subtotal:calculated.subtotal,ivaAmount:calculated.ivaTotal,balanceRemaining:money(remaining),status:remaining===0?"pagado":paid?"parcial":"pendiente",serviceDescription:calculated.items.map(i=>i.name).join(" + ")});
      await c.clientBalance(old.clientId);return updated;
    }
    case "reconcileRecurringPeriod": {
      const service = await hydrateServiceForBilling(c, await c.get("clientServices", data.serviceId));
      if (typeof data.periodStart !== "string" || !validDate(data.periodStart)) throw new HttpError(400, "Período inválido.");
      const [year, month] = data.periodStart.split("-").map(Number);
      const plan = planManualServicePeriod({ ...service, isBillableInCurrentCycle: true, excludedBillingMonths: [] }, month, year);
      if (!plan.eligible || plan.periodStart !== data.periodStart) throw new HttpError(409, "El período cambió. Actualiza la vista previa.");
      const notes = await c.list("billingInvoices", "clientId", service.clientId);
      const evidence = await recurringPeriodEvidence(c, notes, service, plan, c.today);
      if (evidence.status === "issued" && evidence.note?.id === data.invoiceId) return { invoiceId: data.invoiceId, periodStart: plan.periodStart };
      if (evidence.status !== "review" || !evidence.candidate || evidence.candidate.note.id !== data.invoiceId) {
        throw new HttpError(409, "La nota ya no es la única candidata de este servicio y período. Verifica la vista previa.");
      }
      const { note, itemIndex } = evidence.candidate;
      const links = await c.list("billingPeriods", "invoiceId", note.id);
      if (links.some(link => link.status !== "cancelled" && (link.serviceId === service.id || link.legacyItemIndex === itemIndex))) {
        throw new HttpError(409, "La partida de la nota ya tiene un período asociado.");
      }
      c.put("billingPeriods", { id: plan.key, serviceId: service.id, clientId: service.clientId, periodStart: plan.periodStart,
        periodEnd: plan.periodEnd, invoiceId: note.id, status: "issued", legacyItemIndex: itemIndex, reconciledBy: c.user.uid, reconciledAt: new Date().toISOString() });
      const period = plan.periodStart.slice(0, 7);
      if (!service.lastBilledPeriod || service.lastBilledPeriod <= period) {
        const computedNextRenewal = nextRenewalAfterPeriod(service, plan.periodEnd);
        const extendedContractEnd = plan.autoRenewedContractEndDate && (!service.contractEndDate || plan.autoRenewedContractEndDate > service.contractEndDate)
          ? plan.autoRenewedContractEndDate
          : undefined;
        c.put("clientServices", { ...service, lastBilledPeriod: period, lastBilledInvoiceId: note.id,
          ...(extendedContractEnd ? { contractEndDate: extendedContractEnd } : {}),
          nextRenewalDate: String(service.nextRenewalDate || "") > computedNextRenewal ? service.nextRenewalDate : computedNextRenewal });
      }
      return { invoiceId: note.id, periodStart: plan.periodStart };
    }
    case "recur": {
      if(typeof data.expectedTotal!=="number"||!Number.isFinite(data.expectedTotal))throw new HttpError(400,"Falta el total de la vista previa aprobada.");
      const client=await c.get("clients",data.clientId), services=await c.list("clientServices","clientId",client.id);
      if(client.status!=="activo") throw new HttpError(400,"Cliente no activo.");
      if(!Array.isArray(data.serviceIds)||!data.serviceIds.length) throw new HttpError(400,"Selecciona los servicios a emitir.");
      const selected=services.filter(s=>data.serviceIds.includes(s.id));
      if(selected.length!==new Set(data.serviceIds).size) throw new HttpError(400,"La selección contiene servicios de otro cliente o inexistentes.");
      const notes = await c.list("billingInvoices", "clientId", client.id);
      const eligible: EligibleServicePeriod[] = [];
      for(const rawService of selected) {
        const service = await hydrateServiceForBilling(c, rawService);
        const plan = planManualServicePeriod(service, data.month, data.year);
        if(!plan.eligible) throw new HttpError(409,plan.reason);
        const evidence = await recurringPeriodEvidence(c, notes, service, plan, c.today);
        if (evidence.status === "issued") {
          throw new HttpError(409,`El período ${plan.periodStart} ya fue emitido; consulta su documento.`);
        }
        if (evidence.status === "review") throw new HttpError(409, "Hay una nota previa que requiere conciliación. Revisa Control automático antes de emitir.");
        eligible.push(plan);
      }
      const previewTotal=calculateLines(eligible.map(p=>p.line)).total;
      if(data.expectedTotal!==undefined&&cents(data.expectedTotal)!==cents(previewTotal))throw new HttpError(409,"La tarifa cambió después de la vista previa. Revisa el nuevo importe.");
      const method = selected[0].paymentMethod;
      return issueRecurringSale(c, client.id, eligible, selected.every(service => service.paymentMethod === method) ? method : undefined);
    }
    case "payCharge": return payCharge(c,data);
    case "editReceivedPayment":
    case "voidReceivedPayment": {
      const reason = typeof data.reason === "string" ? data.reason.trim().slice(0, 500) : "";
      if (reason.length < 3) throw new HttpError(400, "Indica el motivo del ajuste.");
      if (typeof data.movementId !== "string") throw new HttpError(400, "Selecciona el movimiento del cobro.");
      const movement = await c.get("financialMovements", data.movementId);
      if (movement.status === "anulado" || movement.type !== "ingreso" || !["cobro_cliente", "anticipo_cliente"].includes(movement.category) || cents(movement.amount) <= 0) {
        throw new HttpError(409, "El movimiento ya fue anulado o no corresponde a un cobro recibido.");
      }
      assertReceiptVersion(movement, data.expectedVersion);
      const voiding = action === "voidReceivedPayment";
      const audit = { correctionReason: reason, correctedAt: new Date().toISOString(), correctedBy: c.user.uid, correctionOperationId: c.operationId };
      if (movement.category === "anticipo_cliente") {
        if (typeof movement.relatedEntityId !== "string") throw new HttpError(409, "Falta el vínculo con el anticipo de origen.");
        const advance = await c.get("clientAdvances", movement.relatedEntityId);
        if (advance.movementId !== movement.id || advance.sourcePaymentId) throw new HttpError(409, "El cobro no corresponde al movimiento original del anticipo.");
        assertReceiptVersion(advance, data.expectedOriginVersion);
        const target = { id: advance.id, expectedVersion: data.expectedOriginVersion, reason };
        if (voiding) {
          await execute(c, "voidAdvance", target);
        } else {
          const change = receiptChange(c, movement, data);
          await verifyReceiptAccount(c, movement, change);
          await execute(c, "editAdvance", { ...target, ...change, clientId: advance.clientId, monthsCovered: advance.monthsCovered, notes: advance.notes });
        }
      } else {
        await correctDirectReceipt(c, movement, data, voiding, audit);
      }
      const updated = await c.get("financialMovements", movement.id);
      const receipt = (row: Row) => ({ amount: row.amount, accountId: row.bankAccountId, date: row.date, reference: row.referenceNumber, method: row.paymentMethod, status: row.status });
      return { movementId: movement.id, reason, before: receipt(movement), after: receipt(updated) };
    }
    case "applyAdvance": return payCharge(c,{...data,method:"Anticipo de Cliente"});
    case "applyClientCredit": {
      const charge = await c.get("monthlyCharges", data.chargeId);
      const amount = checkedAmount(data.amount);
      if (charge.status === "anulado" || amount > chargeBalance(charge)) throw new HttpError(409, "El importe supera la deuda pendiente o el comprobante está anulado.");
      const advances = await c.list("clientAdvances", "clientId", charge.clientId);
      const applications = allocateClientCredit(advances, charge.clientId, money(amount));
      const date = checkedDate(data.date);
      if (date > c.maxPaymentDate || applications.some(application => String(advances.find(advance => advance.id === application.advanceId)?.date || "") > date)) {
        throw new HttpError(400, "La fecha de aplicación no puede ser futura ni anterior al anticipo utilizado.");
      }
      const payments = [];
      for (const application of applications) {
        payments.push(await payCharge(c, { ...application, chargeId: charge.id, date, notes: data.notes, method: "Anticipo de Cliente" }));
      }
      return { amount: money(amount), payments };
    }
    case "advance": {
      const client=await c.get("clients",data.clientId), amount=checkedAmount(data.amount), id=randomUUID(), date=checkedDate(data.date);
      if (date > c.maxPaymentDate) throw new HttpError(400, "La fecha del anticipo no puede ser futura más allá de la ventana bancaria (7 días).");
      const reference = typeof data.reference === "string" ? data.reference.trim().slice(0, 200) : "";
      const movementId=await c.bank(amount,data.bankAccountId,id,{date,category:"anticipo_cliente",description:`Anticipo ${client.businessName}`,paymentMethod:data.method||"transferencia",referenceNumber:reference});
      const advance={id,clientId:client.id,date,amount:money(amount),remaining:money(amount),clientName:client.businessName,clientRuc:client.identificationNumber,status:"vigente",applications:[],movementId,
        bankAccountId:data.bankAccountId,bankAccountName:(await c.get("bankAccounts",data.bankAccountId)).bankName,method:String(data.method||"transferencia").slice(0,100),
        monthsCovered:Number(data.monthsCovered)||1,reference,notes:String(data.notes||"").trim().slice(0,500)};
      c.put("clientAdvances",advance); return advance;
    }
    case "editAdvance":
    case "voidAdvance": {
      const old = await c.get("clientAdvances", data.id);
      if (old.deletedAt) {
        if (action === "voidAdvance") return old;
        throw new HttpError(409, "El anticipo ya fue eliminado.");
      }
      if (old.status === "anulado") throw new HttpError(409, "El anticipo está anulado o devuelto.");
      if (data.expectedVersion !== undefined && data.expectedVersion !== (old.version || 0)) throw new HttpError(409, "El anticipo cambió. Actualiza el listado antes de continuar.");
      const reason = typeof data.reason === "string" ? data.reason.trim().slice(0, 500) : "";
      const released = Boolean(old.sourcePaymentId || old.sourceChargeId);
      if ((data.reason !== undefined || released) && reason.length < 3) throw new HttpError(400, "Indica el motivo del ajuste.");
      const audit = reason ? { correctionReason: reason, correctedAt: new Date().toISOString(), correctedBy: c.user.uid, correctionOperationId: c.operationId } : {};
      if (released) return correctReleasedAdvance(c, old, data, action === "voidAdvance", audit);

      const used = cents(old.amount) - cents(old.remaining) - cents(old.refundedAmount || 0);
      const applications = (old.applications || []).filter((item: Row) => item.status !== "reversed");
      if (used < 0 || applications.reduce((sum: number, item: Row) => sum + cents(item.amount), 0) !== used) throw new HttpError(409, "El historial de aplicaciones requiere conciliación.");
      const movement = await advanceMovement(c, old);
      const sourceBank = await c.get("bankAccounts", old.bankAccountId);
      if (action === "voidAdvance") {
        if (cents(old.refundedAmount || 0)) throw new HttpError(409, "Este anticipo tiene una devolución de dinero registrada. Requiere conciliación; no se puede eliminar como un ingreso sin utilizar.");
        if (used) throw new HttpError(409, "Este anticipo ya tiene aplicaciones. Revierte primero los abonos vinculados antes de eliminarlo.");
        const balance = cents(sourceBank.currentBalance) - cents(old.amount);
        if (balance < 0 && !sourceBank.allowOverdraft) throw new HttpError(409, "La corrección dejaría la cuenta sin saldo suficiente. Concilia los movimientos antes de eliminar el anticipo.");
        const cancellation = { status: "anulado", cancelledAt: new Date().toISOString(), cancelledBy: c.user.uid };
        c.put("bankAccounts", { ...sourceBank, currentBalance: money(balance) });
        c.put("financialMovements", { ...movement, ...cancellation, ...audit });
        const advance = { ...old, ...cancellation, ...audit, remaining: 0, deletedAt: cancellation.cancelledAt };
        c.put("clientAdvances", advance);
        return advance;
      }
      const amount = checkedAmount(data.amount), date = checkedDate(data.date);
      if (amount < used + cents(old.refundedAmount || 0)) throw new HttpError(409, "El importe no puede ser menor que lo ya aplicado o devuelto. Revierte los abonos para reducirlo más.");
      if (date > c.maxPaymentDate || applications.some((application: Row) => application.date && application.date < date)) throw new HttpError(400, "La fecha no puede ser futura ni posterior a un abono realizado con este anticipo.");
      const client = await c.get("clients", data.clientId);
      if (data.clientId !== old.clientId && (used || cents(old.refundedAmount || 0))) throw new HttpError(409, "No se puede cambiar el cliente de un anticipo ya aplicado o devuelto.");
      const sameBank = data.bankAccountId === sourceBank.id;
      const bank = sameBank ? sourceBank : await c.get("bankAccounts", data.bankAccountId);
      if ((!sameBank || amount !== cents(old.amount)) && bank.status !== "activa") throw new HttpError(400, "Selecciona una cuenta activa para corregir el importe.");
      const sourceBalance = cents(sourceBank.currentBalance) - cents(old.amount) + (sameBank ? amount : 0);
      if ((!sameBank || amount < cents(old.amount)) && sourceBalance < 0 && !sourceBank.allowOverdraft) throw new HttpError(409, "Saldo bancario insuficiente para corregir el anticipo.");
      if ((!sameBank || amount < cents(old.amount)) && !canUser(c.user, "finanzas", "canCancelPayments")) throw new HttpError(403, "No tienes permiso para revertir importes recibidos.");
      const method = String(data.method || old.method).slice(0, 100), reference = String(data.reference || "").trim().slice(0, 200);
      await verifyReceiptAccount(c, movement, { date, amount: money(amount), bankAccountId: bank.id, method, reference });
      if (!sameBank || amount !== cents(old.amount)) c.put("bankAccounts", { ...sourceBank, currentBalance: money(sourceBalance) });
      if (!sameBank) c.put("bankAccounts", { ...bank, currentBalance: money(cents(bank.currentBalance) + amount) });
      c.put("financialMovements", { ...movement, ...audit, amount: money(amount), date, bankAccountId: bank.id, bankAccountName: bank.bankName, paymentMethod: method, referenceNumber: reference, description: `Anticipo ${client.businessName}` });
      const remaining = amount - used - cents(old.refundedAmount || 0);
      const advance = { ...old, ...audit, clientId: client.id, clientName: client.businessName, clientRuc: client.identificationNumber, date, amount: money(amount), remaining: money(remaining),
        method, reference, bankAccountId: bank.id, bankAccountName: bank.bankName, monthsCovered: Number(data.monthsCovered) || 1, notes: String(data.notes || "").trim().slice(0, 500), status: remaining ? "vigente" : "aplicado" };
      c.put("clientAdvances", advance);
      return advance;
    }
    case "cancelAdvance": {
      const advance=await c.get("clientAdvances",data.id);
      if(advance.status==="anulado") return advance;
      if(cents(advance.remaining)<=0)throw new HttpError(409,"El anticipo no tiene saldo disponible para devolver.");
      await c.bank(-cents(advance.remaining),data.bankAccountId||advance.bankAccountId,advance.id,{date:getEcuadorDate(),category:"devolucion_anticipo",description:"Devolución de anticipo",paymentMethod:advance.method});
      c.put("clientAdvances",{...advance,remaining:0,refundedAmount:money(cents(advance.refundedAmount||0)+cents(advance.remaining)),status:(advance.applications||[]).some((a:Row)=>a.status!=="reversed")?"aplicado":"anulado"}); return advance.id;
    }
    case "cancelCharge": { const charge=await c.get("monthlyCharges",data.id); if(charge.invoiceId) throw new HttpError(409,"Esta deuda pertenece a una venta. Anula la venta con sus efectos explícitos."); return cancelCharge(c,data.id); }
    case "cancelSale": {
      const invoice=await c.get("billingInvoices",data.id);
      if(invoice.documentType!=="nota_venta") throw new HttpError(400,"Documento fuera del alcance comercial.");
      if(invoice.sriInvoiceId) throw new HttpError(409,"La nota de venta tiene una factura SRI vinculada. Revisa el comprobante fiscal antes de realizar ajustes.");
      if(invoice.status==="anulada") return invoice;
      const charges=await c.list("monthlyCharges","invoiceId",invoice.id);
      if(charges.some(ch=>ch.clientId!==invoice.clientId)) throw new HttpError(409,"Relación histórica inconsistente; concilia antes de anular.");
      for(const charge of charges) await cancelCharge(c,charge.id);
      const movements=await c.list("inventoryKardex","referenceId",invoice.id);
      const stockGroups=new Map<string,Row>();
      for(const movement of movements.filter(m=>["SALE","CUSTOMER_RETURN"].includes(m.type))) {
        const key=movement.productId+"/"+movement.warehouseId,group=stockGroups.get(key)||{...movement,quantity:0,value:0};
        group.quantity+=Number(movement.exitQuantity||0)-Number(movement.entryQuantity||0);
        group.value+=Number(movement.exitTotalCost||0)-Number(movement.entryTotalCost||0);stockGroups.set(key,group);
      }
      for(const group of stockGroups.values()) {
        if(group.quantity<0)throw new HttpError(409,"Kardex de la venta inconsistente; concilia antes de anular.");
        if(group.quantity===0)continue;
        const original:Row={...group,exitQuantity:group.quantity,exitUnitCost:group.value/group.quantity,exitTotalCost:group.value};
        const product=await c.get("inventoryProducts",original.productId), whId=original.warehouseId, qty=Number(original.exitQuantity), current=Number(product.stockByWarehouse?.[whId]||0);
        const stock=Number(product.stock)+qty;
        const cost=stock ? (Number(product.stock)*Number(product.baseCost)+qty*Number(original.exitUnitCost))/stock : 0;
        c.put("inventoryProducts",{...product,stock,baseCost:cost,stockByWarehouse:{...product.stockByWarehouse,[whId]:current+qty}});
        c.put("inventoryKardex",{...original,id:randomUUID(),type:"CUSTOMER_RETURN",reversesId:original.id,exitQuantity:0,exitTotalCost:0,entryQuantity:qty,entryUnitCost:original.exitUnitCost,entryTotalCost:original.exitTotalCost,balanceQuantity:current+qty,balanceAverageCost:cost,balanceTotalCost:money(cents((current+qty)*cost)),date:getEcuadorDate(),concept:`Reversión ${invoice.documentNumber}`});
      }
      await cancelSalePeriods(c, invoice);
      c.put("billingInvoices",{...invoice,status:"anulada",cancelReason:data.reason||"Anulación comercial",cancelledAt:new Date().toISOString()});
      return invoice.id;
    }
    case "retireClient": {
      const client=await c.get("clients",data.id), services=await c.list("clientServices","clientId",client.id);
      for(const service of services) c.put("clientServices",{...service,status:"retirado",isBillableInCurrentCycle:false});
      c.put("clients",{...client,status:"retirado",totalActiveServices:0}); return client.id;
    }
    case "retireService": {
      const service=await c.get("clientServices",data.id), client=await c.get("clients",service.clientId), services=await c.list("clientServices","clientId",client.id);
      c.put("clientServices",{...service,status:"retirado",isBillableInCurrentCycle:false});
      c.put("clients",{...client,totalActiveServices:services.filter(s=>s.id!==service.id&&s.status==="activo").length}); return service.id;
    }
    case "bankMovement": {
      if(String(data.category).startsWith("transferencia")) throw new HttpError(400,"Utiliza la operación de transferencia completa.");
      const id=randomUUID(), amount=checkedAmount(data.amount), date=checkedDate(data.date);
      const movementId=await c.bank(data.type==="egreso"?-amount:amount,data.bankAccountId,id,{...data,date});
      return c.writes.get("financialMovements/"+movementId);
    }
    case "transfer": {
      if(data.fromId===data.toId) throw new HttpError(400,"Selecciona dos cuentas distintas.");
      const amount=checkedAmount(data.amount), id=randomUUID(), date=checkedDate(data.date);
      await c.bank(-amount,data.fromId,id,{date,category:"transferencia_interna",transferId:id,description:data.description||"Transferencia interna",paymentMethod:"transferencia"});
      await c.bank(amount,data.toId,id,{date,category:"transferencia_interna",transferId:id,description:data.description||"Transferencia interna",paymentMethod:"transferencia"}); return id;
    }
    case "paySupplier": {
      const invoice=await c.get("purchaseInvoices",data.purchaseInvoiceId), amount=checkedAmount(data.amount), balance=cents(invoice.balanceRemaining);
      assertPurchaseActive(invoice);
      if(amount>balance) throw new HttpError(409,"El pago excede la cuenta por pagar.");
      const id=randomUUID(), date=checkedDate(data.date);
      let movementId:string|null=null;
      if(data.supplierCreditId){const credit=await c.get("supplierCredits",data.supplierCreditId);if(credit.supplierId!==invoice.supplierId||amount>cents(credit.remaining))throw new HttpError(409,"Saldo del proveedor insuficiente o de otro proveedor.");c.put("supplierCredits",{...credit,remaining:money(cents(credit.remaining)-amount),status:cents(credit.remaining)===amount?"applied":"available"});}
      else movementId=await c.bank(-amount,data.bankAccountId,id,{date,category:"pago_proveedor",description:`Pago ${invoice.documentNumber}`,paymentMethod:data.paymentMethod||"transferencia",purchaseInvoiceId:invoice.id});
      c.put("purchaseInvoices",{...invoice,paidAmount:money(cents(invoice.paidAmount||0)+amount),balanceRemaining:money(balance-amount),paymentStatus:balance===amount?"pagado":"abono_parcial"});
      const payment={...data,id,date,supplierId:invoice.supplierId,supplierName:invoice.supplierName,amount:money(amount),movementId,registeredBy:c.user.uid,createdAt:new Date().toISOString()};
      c.put("supplierPayments",payment); return payment;
    }
    case "editPurchase": return editPurchase(c, data);
    case "deletePurchase": return deletePurchase(c, data);
    case "purchase": {
      const documentNumber = typeof data.documentNumber === "string" ? data.documentNumber.trim() : "";
      if (!documentNumber) throw new HttpError(400, "Indica el número de comprobante.");
      const supplier = await resolvePurchaseSupplier(c, data), id = randomUUID(), date = checkedDate(data.date);
      const key = await availablePurchaseNumber(c, supplier.id, documentNumber);
      const calculation=calculateLines((data.items||[]).map((i:Row)=>({...i,unitPrice:i.unitCost}))); let inventory=false;
      for(const item of calculation.items) {
        if(!item.productId) continue;
        const product=await c.get("inventoryProducts",item.productId); if(!product.tracksStock||product.type==="servicio") continue;
        const wh=await c.get("inventoryWarehouses",item.warehouseId), qty=Number(item.quantity), current=Number(product.stockByWarehouse?.[wh.id]||0), stock=Number(product.stock)+qty;
        const netCost=item.quantity?Number(item.subtotal)/item.quantity:0;
        const cost=(Number(product.stock)*Number(product.baseCost)+Number(item.subtotal))/stock;
        c.put("inventoryProducts",{...product,stock,baseCost:cost,stockByWarehouse:{...product.stockByWarehouse,[wh.id]:current+qty}});
        c.put("inventoryKardex",{id:randomUUID(),date,productId:product.id,productName:product.name,warehouseId:wh.id,warehouseName:wh.name,type:"PURCHASE_RECEIPT",referenceId:id,referenceDocNumber:documentNumber,concept:`Compra ${documentNumber}`,entryQuantity:qty,entryUnitCost:netCost,entryTotalCost:item.subtotal,balanceQuantity:current+qty,balanceAverageCost:cost,balanceTotalCost:money(cents((current+qty)*cost))}); inventory=true;
      }
      const invoice={...data,...calculation,id,date,documentNumber,supplierId:supplier.id,supplierName:supplier.razonSocial,supplierRuc:supplier.ruc,status:"registrado",ivaAmount:calculation.ivaTotal,paidAmount:0,balanceRemaining:calculation.total,paymentStatus:"pendiente",inventoryStatus:inventory?"ingresado":"no_aplica"};
      c.put("purchaseInvoices",invoice); c.put("purchaseUniqueness",{id:key,purchaseInvoiceId:id});
      const paid=data.paymentCondition==="contado"?calculation.total:Number(data.paidAmount||0);
      if(paid) await execute(c,"paySupplier",{...data,purchaseInvoiceId:id,amount:paid,date});
      return c.writes.get("purchaseInvoices/"+id);
    }
  }
}

function visibleCommercialResult<T>(user: UserProfile, action: CommercialCommand["action"], result: T): T {
  if (!result || typeof result !== "object") return result;
  if (["assignService", "editService", "retireService", "setServiceBillingExclusion"].includes(action)) {
    const service = { ...visibleServiceData(user, "clientServices", result as Row) };
    if (!canViewServicePrices(user)) delete service.invoice;
    return service as T;
  }
  if (action === "createProduct" || action === "editProduct") return visibleServiceData(user, "inventoryProducts", result as Row) as T;
  if (["createBank", "editBank", "adjustBank"].includes(action)) return visibleServiceData(user, "bankAccounts", result as Row) as T;
  if (["issueSale", "convertQuote", "editSale", "recur"].includes(action)) return visibleServiceData(user, "billingInvoices", result as Row) as T;
  return result;
}

const recurringJobActor: UserProfile = {
  uid: "scheduled-recurring-billing", email: "", displayName: "Facturación recurrente programada",
  role: "superadmin", status: "activo", permissions: ["manage_finance"],
};

async function scheduledClients(db: Firestore) {
  const active = await db.collection("clientServices").where("status", "==", "activo").select("clientId").get();
  return [...new Set(active.docs.map(doc => doc.get("clientId")).filter((id): id is string => typeof id === "string" && id !== ""))].sort();
}

async function scheduledClientPeriods(c: Context, clientId: string, date: string) {
  const client = await c.get("clients", clientId, false);
  if (client.status !== "activo") return [];
  const services = await c.list("clientServices", "clientId", clientId);
  const notes = await c.list("billingInvoices", "clientId", clientId);
  return (await Promise.all(services.map(async rawService => {
    if (rawService.status !== "activo") return [];
    const service = await hydrateServiceForBilling(c, rawService);
    const identity = { clientId, clientName: String(client.businessName || ""), serviceId: String(service.id), serviceName: String(service.planName || "") };
    let periods: EligibleServicePeriod[];
    try {
      const start = serviceBillingStart(service);
      if (!start || !validDate(start)) throw new CommercialValidationError("Falta una fecha válida de inicio de facturación.");
      periods = scheduledServicePeriods({ ...service, automaticBillingEnabled: true, isBillableInCurrentCycle: true, excludedBillingMonths: [] }, date);
    } catch (error) {
      if (!(error instanceof CommercialValidationError)) throw error;
      return [{ plan: null, row: { ...identity, periodStart: date, periodEnd: null, total: null,
        status: "review" as const, reason: error.message, documentNumber: undefined, candidateInvoiceId: undefined } }];
    }
    return Promise.all(periods.map(async plan => {
      const period = plan.periodStart.slice(0, 7);
      const reason = service.automaticBillingEnabled === false ? "Emisión automática desactivada."
        : !isServiceBillable(service, period) ? "Servicio excluido de la facturación de este período." : undefined;
      const evidence = await recurringPeriodEvidence(c, notes, service, plan, c.today > date ? c.today : date);
      const status = reason && evidence.status === "ready" ? "excluded" as const : evidence.status;
      return { plan, paymentMethod: service.paymentMethod as string | undefined, row: {
        ...identity,
        periodStart: plan.periodStart, periodEnd: plan.periodEnd, total: calculateLines([plan.line]).total, status,
        reason: evidence.reason || (status === "excluded" ? reason : undefined),
        documentNumber: evidence.note?.documentNumber as string | undefined,
        candidateInvoiceId: evidence.candidate?.note.id as string | undefined,
      } };
    }));
  }))).flat();
}

export async function previewScheduledRecurringBilling(db: Firestore, date: string) {
  if (!validDate(date)) throw new HttpError(400, "Selecciona una fecha válida para la vista previa.");
  const clientIds = await scheduledClients(db);
  const rows: Awaited<ReturnType<typeof scheduledClientPeriods>>[number]["row"][] = [];
  for (let offset = 0; offset < clientIds.length; offset += 8) {
    const batch = await Promise.all(clientIds.slice(offset, offset + 8).map(clientId => db.runTransaction(async tx =>
      scheduledClientPeriods(new Context(db, tx, recurringJobActor, "preview", date), clientId, date), { readOnly: true })));
    rows.push(...batch.flat().map(entry => entry.row));
  }
  return { date, rows: rows.sort((a, b) => a.clientName.localeCompare(b.clientName, "es") || a.periodStart.localeCompare(b.periodStart)) };
}

export async function runScheduledRecurringBilling(db: Firestore, today = getEcuadorDate(), date = today, stopAt = Date.now() + 45_000) {
  const skipped = { date, issued: 0, reviewCount: 0, failures: [], pendingCount: 0 };
  if (!validDate(today) || !validDate(date) || date > today) return skipped;
  const runRef = db.collection("recurringScheduleRuns").doc(date);
  const invocation = randomUUID();
  const startedAt = new Date().toISOString();
  const runState = await db.runTransaction(async tx => {
    const previous = (await tx.get(runRef)).data();
    // Revisar altas posteriores al primer barrido y volver a comprobar el día al cerrarlo.
    const checkedRecently = previous?.dailyCalendar && previous.checkedOn === today &&
      Date.now() - Date.parse(previous.completedAt) < 3_600_000;
    if ((previous?.status === "completed" && checkedRecently) || (previous?.status === "running"
      && Date.now() - Date.parse(previous.startedAt) < 90_000)) return null;
    tx.set(runRef, { ...previous, date, invocation, startedAt, dailyCalendar: true, checkedOn: today, status: "running", issued: previous?.issued || 0, reviewCount: previous?.reviewCount || 0 });
    return {
      cursor: previous?.dailyCalendar && typeof previous.cursor === "string" ? previous.cursor : "",
      reviewCount: previous?.dailyCalendar && previous.cursor ? Number(previous.reviewCount || 0) : 0,
      failures: (previous?.dailyCalendar && previous.cursor ? previous.failures || [] : []) as { clientId: string; error: string }[],
    };
  });
  if (!runState) return skipped;

  let clientIds: string[];
  try {
    clientIds = (await scheduledClients(db)).filter(clientId => clientId > runState.cursor);
  } catch (error) {
    await db.runTransaction(async tx => {
      const run = (await tx.get(runRef)).data();
      if (run?.invocation === invocation) tx.set(runRef, { ...run, status: "failed",
        failures: [{ clientId: "", error: "No se pudo consultar los servicios activos." }], completedAt: new Date().toISOString() });
    });
    throw error;
  }
  const failures = [...runState.failures];
  let issued = 0, reviewCount = runState.reviewCount, processed = 0, cursor = runState.cursor;
  for (const clientId of clientIds) {
    if (Date.now() >= stopAt) break;
    try {
      const result = await db.runTransaction(async tx => {
        const c = new Context(db, tx, recurringJobActor, randomUUID(), today);
        const run = await c.get("recurringScheduleRuns", date);
        if (run.invocation !== invocation) throw new HttpError(409, "La corrida fue retomada por otra ejecución.");
        const periods = await scheduledClientPeriods(c, clientId, date);
        const ready = periods.flatMap(entry => entry.plan && entry.row.status === "ready"
          ? [{ plan: entry.plan, paymentMethod: entry.paymentMethod }] : []);
        const review = periods.filter(entry => entry.row.status === "review").length;
        if (!ready.length) return { created: 0, review };
        const invoiceIds: string[] = [];
        for (const { plan, paymentMethod } of ready) {
          const invoice = await issueRecurringSale(c, clientId, [plan], paymentMethod, date);
          invoiceIds.push(invoice.id);
        }
        c.commit("scheduledRecurringBilling", { invoiceIds, scheduledDate: date }, digest([date, clientId, ready.map(({ plan }) => plan.key)]));
        tx.update(runRef, { issued: Number(run.issued || 0) + invoiceIds.length });
        return { created: invoiceIds.length, review };
      });
      issued += result.created;
      reviewCount += result.review;
    } catch (error) {
      if (!(error instanceof HttpError)) console.error("[recurring-schedule] Error de emisión", clientId, error);
      failures.push({ clientId, error: error instanceof HttpError ? error.message : "No se pudo emitir el ciclo." });
    }
    processed++;
    cursor = clientId;
  }
  const pendingCount = clientIds.length - processed;
  await db.runTransaction(async tx => {
    const run = (await tx.get(runRef)).data();
    if (run?.invocation === invocation) tx.set(runRef, { ...run, reviewCount, failures, pendingCount,
      cursor: pendingCount ? cursor : "", status: failures.length || reviewCount || pendingCount ? "partial" : "completed",
      completedAt: new Date().toISOString() });
  });
  return { date, issued, reviewCount, failures, pendingCount };
}

export async function executeCommercial(user:UserProfile, command:CommercialCommand, database?:Firestore) {
  const permission=["createClient","assignService","editService","retireClient","retireService","setServiceBillingExclusion"].includes(command.action)?"manage_clients":["createProduct","editProduct","inventoryTransfer","inventoryAdjustment"].includes(command.action)?"manage_network":"manage_finance";
  const salesClient = command.action === "createClient" && canCreateSalesClient(user);
  if (!salesClient) requirePermission(user,permission);
  if (command.action === "createClient" && command.data.service && !canUser(user, "clientes", "canEditClient")) throw new HttpError(403, "No tienes permiso para asignar un servicio al crear el cliente.");
  if (permission === "manage_finance" && !canViewFinancialAmounts(user)) throw new HttpError(403, "No tienes permiso para operar con importes comerciales o financieros.");
  if (command.action === "convertQuote" && !canConvertBillingQuote(user, "ventas") && !canConvertBillingQuote(user, "facturacion")) {
    throw new HttpError(403, "No tienes permiso para convertir cotizaciones en notas de venta.");
  }
  const salesScreen = command.action === "issueSale" ? "nueva_venta"
    : ["editSale", "cancelSale"].includes(command.action) ? "notas_venta"
    : ["recur", "startRun", "processRun", "reconcileRecurringPeriod"].includes(command.action) ? "recurrentes" : undefined;
  if (salesScreen && !canAccessSubmodule(user, "ventas", salesScreen)) throw new HttpError(403, "No tienes acceso a esta función de Ventas.");
  const purchaseScreen = ["editPurchase", "deletePurchase"].includes(command.action) ? "historial_compras" : command.action === "purchase" ? "registrar_compra" : command.action === "supplierCredit" ? "notas_credito" : command.action === "supplierDebit" ? "notas_debito" : undefined;
  if (purchaseScreen && !canAccessSubmodule(user, "compras", purchaseScreen)) throw new HttpError(403, "No tienes acceso a esta función de Compras.");
  if (["editReceivedPayment", "voidReceivedPayment"].includes(command.action) && !canAccessSubmodule(user, "finanzas", "reportes")) {
    throw new HttpError(403, "No tienes acceso al reporte de pagos recibidos.");
  }
  if (["editAdvance", "voidAdvance"].includes(command.action) && !canAccessSubmodule(user, "finanzas", "anticipos") &&
    !(user.permissionModelVersion !== 2 && canAccessSubmodule(user, "finanzas", "cobranzas"))) {
    throw new HttpError(403, "No tienes acceso a Anticipos.");
  }
  if(user.role==="consulta") throw new HttpError(403,"Perfil de consulta.");
  const grants:Partial<Record<CommercialCommand["action"],[Parameters<typeof canUser>[1],string]>>={
    createClient:["clientes","canCreateClient"],assignService:["clientes","canEditClient"],editService:["clientes","canEditClient"],retireClient:["clientes","canDeleteClient"],retireService:["clientes","canEditClient"],setServiceBillingExclusion:["clientes","canEditClient"],
    issueSale:["ventas","canCreateInvoice"],editSale:["ventas","canEditPrices"],recur:["ventas","canCreateInvoice"],reconcileRecurringPeriod:["ventas","canCreateInvoice"],cancelSale:["ventas","canCancelInvoices"],
    payCharge:["finanzas","canRegisterReceipts"],advance:["finanzas","canRegisterReceipts"],applyAdvance:["finanzas","canRegisterReceipts"],applyClientCredit:["finanzas","canRegisterReceipts"],cancelCharge:["finanzas","canCancelPayments"],cancelAdvance:["finanzas","canCancelPayments"],
    bankMovement:["finanzas",command.data.type==="egreso"?"canRegisterExpenses":"canRegisterReceipts"],createBank:["finanzas","canManageBankAccounts"],editBank:["finanzas","canManageBankAccounts"],adjustBank:["finanzas","canManageBankAccounts"],transfer:["finanzas","canTransferFunds"],manualCharge:["finanzas","canRegisterReceipts"],
    expense:["finanzas","canRegisterExpenses"],editExpense:["finanzas","canRegisterExpenses"],deleteExpense:["finanzas","canRegisterExpenses"],startRun:["ventas","canCreateInvoice"],processRun:["ventas","canCreateInvoice"],
    editAdvance:["finanzas","canRegisterReceipts"],voidAdvance:["finanzas","canCancelPayments"],
    reverseApplication:["finanzas","canCancelPayments"],editReceivedPayment:["finanzas","canRegisterReceipts"],voidReceivedPayment:["finanzas","canCancelPayments"],
    editPurchase:["compras","canEditPurchase"],deletePurchase:["compras","canDeletePurchase"],purchase:["compras","canRegisterPurchase"],paySupplier:["compras","canApprovePayments"],supplierCredit:["compras","canRegisterPurchase"],supplierDebit:["compras","canRegisterPurchase"],
    createProduct:["inventarios",command.data.type==="servicio"?"canCreateService":"canCreateProduct"],editProduct:["inventarios","canEditProduct"],inventoryTransfer:["inventarios","canTransferWarehouses"],inventoryAdjustment:["inventarios","canAdjustStock"],
  };
  const grant=grants[command.action];
  if(grant&&!canUser(user,grant[0],grant[1])&&!salesClient)throw new HttpError(403,"No tienes autorización para esta acción comercial.");
  const db=database||adminServices().db, requestHash=digest({action:command.action,data:command.data});
  return db.runTransaction(async tx=>{
    const existing=(await tx.get(db.collection("operationLog").doc(command.operationId))).data();
    if(existing) {
      if(existing.actorId!==user.uid || existing.source?.requestHash!==requestHash) throw new HttpError(409,"Identificador de operación utilizado con otros datos.");
      return visibleCommercialResult(user, command.action, existing.source.result);
    }
    const c=new Context(db,tx,user,command.operationId);
    const result=await execute(c,command.action,command.data);
    c.commit(command.action,result,requestHash);
    return visibleCommercialResult(user, command.action, result);
  });
}
