import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getEcuadorDate } from "../date-utils.ts";
import { executeCommercial, previewScheduledRecurringBilling, runScheduledRecurringBilling, type CommercialCommand } from "./commercial.ts";
import { schemas } from "./schemas.ts";
import { save, remove } from "./operations.ts";
import { numberHistoricalTickets } from "./ticket-sequence.ts";
import { requiresPublicTicketReply } from "../ticket-status.ts";
import { expenseCategoriesWithDefaults } from "../expense-categories.ts";
import { collectionPermissions } from "../permissions.ts";
import { planSnapshotRecovery } from "../recovery-plan.ts";
import { addDays, planServicePeriod, calculateLines, scheduledServicePeriods, previewScheduledService, initialServicePeriod, serviceBillingStart } from "../commercial-core.ts";
import { activeReceivables, summarizeOperatingExpenses, summarizeReceivables, summarizeCash } from "../financial-summary.ts";
import { receivedPayments } from "../payment-report.ts";
import type { Firestore } from "firebase-admin/firestore";
import type { UserProfile } from "@/types";

// Transactional adapter: runs the production command, stages writes, commits atomically.
// This is not evidence of deployed Firestore rules; emulator coverage is separate.
import { Database } from "./testing/commercial-database.ts";

const user:UserProfile={uid:"qa",email:"qa@example.test",displayName:"QA",role:"superadmin",status:"activo",permissions:["all"]};
const initial=()=>({clients:[{id:"a",businessName:"PRUEBA CLIENTE",identificationType:"PASAPORTE",identificationNumber:"QA-00001",status:"activo",currentBalance:0},{id:"b",businessName:"PRUEBA CLIENTE B",identificationNumber:"QA-00002",status:"activo",currentBalance:0}],inventoryProducts:[{id:"srv",name:"Servicio QA",sku:"QA",type:"servicio",salePrice:100,ivaRate:15,stock:0,tracksStock:false,status:"activo"}],bankAccounts:[{id:"bank",bankName:"Banco QA",currentBalance:1000,initialBalance:1000,status:"activa"},{id:"bank2",bankName:"Banco QA 2",currentBalance:0,initialBalance:0,status:"activa"}],suppliers:[{id:"supplier",razonSocial:"PROVEEDOR QA",ruc:"QA-111",status:"activo"}]});
const run=(db:Database,action:CommercialCommand["action"],data:Record<string,any>,operationId=randomUUID())=>executeCommercial(user,{action,data,operationId},db as unknown as Firestore);
const sale=(clientId="a",extra={})=>({clientId,documentType:"nota_venta",status:"registrado",date:"2026-10-01",items:[{id:"line",productId:"srv",name:"Servicio QA",quantity:1,unitPrice:100,ivaRate:15,discount:0}],paymentMethod:"credito",...extra});

test("Los cobros y pagos aceptan fecha efectiva bancaria (hasta +7 días) y rechazan fechas fuera de ventana sin alterar saldos", async () => {
  const db = new Database(initial());
  const today = getEcuadorDate();
  const bankNextBusinessDay = addDays(today, 2); // Ej. sábado 26/12 -> lunes 28/12
  const tooFarFuture = addDays(today, 8);
  const invoice = await run(db, "issueSale", sale());
  const chargeId = `chg-inv-${invoice.id}`;
  const cobro = { chargeId, bankAccountId: "bank", amount: 40, reference: "PAGO-QA", method: "Transferencia Bancaria" };
  await assert.rejects(run(db, "payCharge", { ...cobro, date: tooFarFuture }), /fecha del cobro no puede ser futura/);
  await assert.rejects(run(db, "bankMovement", {
    bankAccountId: "bank", type: "ingreso", category: "ingreso_extraordinario", date: tooFarFuture, amount: 10,
  }), /fecha del movimiento debe ser válida y no puede ser futura/);
  assert.equal(db.list("financialMovements").length, 0);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1000);
  assert.equal(db.row("monthlyCharges", chargeId).balanceRemaining, 115);

  // Fecha efectiva bancaria del siguiente día hábil (ej. +2 días) debe registrarse en CxC, banco y CxP
  const recorded = await run(db, "payCharge", { ...cobro, date: bankNextBusinessDay });
  assert.equal(db.row("financialMovements", recorded.movementId).date, bankNextBusinessDay);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1040);
  assert.equal(db.row("monthlyCharges", chargeId).balanceRemaining, 75);

  // También CxP (pago a proveedor) con la misma fecha efectiva bancaria
  const purchase = await run(db, "purchase", {
    supplierId: "supplier",
    documentNumber: "001-001-000000111",
    date: today,
    paymentCondition: "credito",
    inventoryStatus: "no_aplica",
    items: [{ id: "p-1", name: "Servicio proveedor", quantity: 1, unitCost: 50, discount: 0, ivaRate: 0, warehouseId: "wh-1" }],
  });
  await run(db, "paySupplier", {
    purchaseInvoiceId: purchase.id,
    amount: 50,
    date: bankNextBusinessDay,
    bankAccountId: "bank",
    paymentMethod: "transferencia",
    reference: "TRF-PROV-28",
  });
  assert.equal(db.row("purchaseInvoices", purchase.id).balanceRemaining, 0);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 990);
});


test("Convertir una cotización registra una sola vez el cobro, el inventario y el vínculo con la nota", async () => {
  const router = { id: "router", name: "Router QA", type: "producto", salePrice: 100, ivaRate: 15, baseCost: 50,
    stock: 3, stockByWarehouse: { bodega: 3 }, tracksStock: true, status: "activo" };
  const quote = { id: "quote-a", quoteNumber: "COT-2026-0001", clientId: "a", status: "aprobada", total: 115,
    items: [{ ...sale().items[0], productId: router.id, name: router.name }] };
  const db = new Database({ ...initial(), billingQuotes: [quote], inventoryProducts: [router],
    inventoryWarehouses: [{ id: "bodega", name: "Bodega QA", status: "activo" }] });
  const data = { quoteId: quote.id, paymentMethod: "transferencia", bankAccountId: "bank", warehouseId: "bodega", expectedTotal: 115 };
  const operationId = randomUUID();

  const invoice = await run(db, "convertQuote", data, operationId);
  assert.equal(invoice.documentType, "nota_venta");
  assert.equal(invoice.total, 115);
  assert.equal(db.row("billingQuotes", quote.id).status, "facturada");
  assert.equal(db.row("billingQuotes", quote.id).invoiceId, invoice.id);
  assert.equal(db.row("billingQuotes", quote.id).invoiceNumber, invoice.documentNumber);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1115);
  assert.equal(db.row("monthlyCharges", `chg-inv-${invoice.id}`).balanceRemaining, 0);
  assert.equal((await run(db, "convertQuote", data, operationId)).id, invoice.id);
  await assert.rejects(run(db, "convertQuote", data), /ya fue convertida/);
  assert.equal(db.row("inventoryProducts", router.id).stockByWarehouse.bodega, 2);
  assert.equal(db.list("inventoryKardex")[0].referenceId, invoice.id);
  assert.equal(db.list("inventoryKardex").length, 1);
  assert.equal(db.list("billingInvoices").length, 1);
  assert.equal(db.list("financialMovements").length, 1);
});

test("Una cotización a crédito crea cartera y la conversión fallida conserva la cotización", async () => {
  const quote = { id: "quote-a", quoteNumber: "COT-2026-0001", clientId: "a", status: "aprobada", total: 115,
    items: [{ ...sale().items[0], name: "Servicio a medida", productId: "custom-1780358400000" }] };
  const db = new Database({ ...initial(), billingQuotes: [quote] });

  await assert.rejects(run(db, "convertQuote", { quoteId: quote.id, paymentMethod: "transferencia" }), /cuenta de recepción/);
  assert.equal(db.row("billingQuotes", quote.id).status, "aprobada");
  assert.equal(db.list("billingInvoices").length, 0);
  assert.equal(db.list("documentNumbers").length, 0);
  assert.equal(db.list("monthlyCharges").length, 0);

  const creditDueDate = "2099-12-31";
  const invoice = await run(db, "convertQuote", { quoteId: quote.id, paymentMethod: "credito", creditDueDate });
  const charge = db.row("monthlyCharges", `chg-inv-${invoice.id}`);
  assert.equal(charge.balanceRemaining, 115);
  assert.equal(charge.maxPaymentDate, creditDueDate);
  assert.equal(invoice.items[0].name, "Servicio a medida");
  assert.equal(db.list("financialMovements").length, 0);
});

test("La conversión detecta una nota antigua emitida sin actualizar su cotización", async () => {
  const quote = { id: "quote-a", quoteNumber: "COT-2026-0001", clientId: "a", status: "aprobada", items: sale().items };
  const db = new Database({ ...initial(), billingQuotes: [quote] });
  const oldInvoice = await run(db, "issueSale", sale("a", { notes: "Nota de Venta desde Cotización COT-2026-0001. " }));

  await assert.rejects(run(db, "convertQuote", { quoteId: quote.id, paymentMethod: "credito" }),
    error => error instanceof Error && error.message.includes(oldInvoice.documentNumber));
  assert.equal(db.list("billingInvoices").length, 1);
});

test("La venta mixta lleva la fecha real de transferencia a cartera, banco y reporte de pagos", async () => {
  const db = new Database(initial());
  const invoice = await run(db, "issueSale", sale("a", {
    paymentMethod: "transferencia", transferenciaFecha: "2026-09-28", transferenciaRef: "000921",
    paymentAccounts: { transferencia: "bank", efectivo: "bank2" },
    paymentsBreakdown: { transferencia: 100, efectivo: 15, tarjeta: 0, credito: 0 },
  }));
  const charge = db.row("monthlyCharges", `chg-inv-${invoice.id}`);
  const transfer = charge.payments.find((payment: { method: string }) => payment.method === "transferencia");
  assert.equal(invoice.date, "2026-10-01");
  assert.equal(charge.saleDate, invoice.date);
  assert.equal(charge.paymentDate, invoice.date);
  assert.equal(charge.payments.find((payment: { method: string }) => payment.method === "efectivo").date, invoice.date);
  assert.equal(transfer.date, "2026-09-28");
  assert.equal(db.row("payments", transfer.id).date, transfer.date);
  assert.equal(db.row("paymentApplications", transfer.id).date, transfer.date);
  assert.equal(db.row("financialMovements", transfer.movementId).date, transfer.date);
  const receipts = receivedPayments({ monthlyCharges: [charge], financialMovements: db.list("financialMovements"), bankAccounts: db.list("bankAccounts") });
  assert.equal(receipts.find(payment => payment.reference === "000921")?.date, transfer.date);
  assert.equal(charge.balanceRemaining, 0);
});

test("La venta por transferencia rechaza fechas imposibles o futuras y admite ventas anteriores sin fecha separada", async () => {
  const db = new Database(initial());
  const transfer = { paymentMethod: "transferencia", bankAccountId: "bank" };
  for (const transferenciaFecha of ["2026-02-30", "2999-01-01"]) {
    await assert.rejects(run(db, "issueSale", sale("a", { ...transfer, transferenciaFecha })), /fecha.*transferencia/i);
  }
  assert.equal(db.list("billingInvoices").length, 0);
  assert.equal(db.list("sequences").length, 0);
  assert.equal(db.list("financialMovements").length, 0);

  const invoice = await run(db, "issueSale", sale("a", transfer));
  assert.equal(db.list("financialMovements")[0].date, invoice.date);
});

test("Un borrador conserva la fecha de transferencia hasta que se registra el cobro", async () => {
  const db = new Database(initial());
  const draft = await run(db, "issueSale", sale("a", {
    status: "borrador", paymentMethod: "transferencia", bankAccountId: "bank", transferenciaFecha: "2026-09-28",
  }));
  assert.equal(draft.transferenciaFecha, "2026-09-28");
  assert.equal(db.list("financialMovements").length, 0);
  await run(db, "editSale", { id: draft.id, updates: { transferenciaFecha: "2026-09-29" } });
  const invoice = await run(db, "editSale", { id: draft.id, updates: { status: "registrado" } });
  assert.equal(invoice.date, "2026-10-01");
  assert.equal(db.list("financialMovements")[0].date, "2026-09-29");
});

test("La corrección de un cobro cambia cuenta, importe y aplicaciones con el mismo identificador de movimiento", async () => {
  const db = new Database(initial());
  const invoice = await run(db, "issueSale", sale());
  const chargeId = `chg-inv-${invoice.id}`;
  const first = await run(db, "payCharge", { chargeId, amount: 20, bankAccountId: "bank", reference: "001" });
  const other = await run(db, "payCharge", { chargeId, amount: 30, bankAccountId: "bank", reference: "001" });
  const originalInvoice = structuredClone(db.row("billingInvoices", invoice.id));
  const command = { movementId: first.movementId, expectedVersion: 1, expectedOriginVersion: db.row("monthlyCharges", chargeId).version,
    date: "2026-10-20", bankAccountId: "bank2", amount: 35, method: "transferencia", reference: "000321", reason: "Cuenta e importe del extracto" };

  await run(db, "editReceivedPayment", command);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1030);
  assert.equal(db.row("bankAccounts", "bank2").currentBalance, 35);
  assert.equal(db.row("clients", "a").currentBalance, 50);
  assert.equal(db.row("monthlyCharges", chargeId).paidAmount, 65);
  assert.equal(db.row("payments", first.id).reference, "000321");
  assert.equal(db.row("paymentApplications", first.id).amount, 35);
  assert.equal(db.row("financialMovements", first.movementId).correctionReason, command.reason);
  assert.equal(db.row("financialMovements", other.movementId).referenceNumber, "001");
  assert.equal(db.list("financialMovements").length, 2);
  assert.deepEqual(db.row("billingInvoices", invoice.id), originalInvoice);
  await assert.rejects(run(db, "editReceivedPayment", command), { status: 409 });
});

test("Anular un cobro erróneo reabre la deuda una vez y conserva el movimiento y su auditoría", async () => {
  const db = new Database(initial());
  const invoice = await run(db, "issueSale", sale());
  const chargeId = `chg-inv-${invoice.id}`;
  const payment = await run(db, "payCharge", { chargeId, amount: 115, bankAccountId: "bank" });
  const data = { movementId: payment.movementId, expectedVersion: 1, expectedOriginVersion: db.row("monthlyCharges", chargeId).version, reason: "Registro de cobro duplicado" };
  const before = structuredClone([...db.rows]);
  db.failCommit = true;
  await assert.rejects(run(db, "voidReceivedPayment", data), /Injected/);
  assert.deepEqual([...db.rows], before);
  db.failCommit = false;
  const operationId = randomUUID();
  await run(db, "voidReceivedPayment", data, operationId);
  await run(db, "voidReceivedPayment", data, operationId);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1000);
  assert.equal(db.row("monthlyCharges", chargeId).status, "pendiente");
  assert.equal(db.row("clients", "a").currentBalance, 115);
  assert.equal(db.row("financialMovements", payment.movementId).status, "anulado");
  assert.equal(db.row("paymentApplications", payment.id).status, "reversed");
  assert.equal(db.list("clientAdvances").length, 0);
  assert.equal(db.row("operationLog", operationId).type, "voidReceivedPayment");
});

test("El reporte reutiliza los controles del anticipo aplicado y permite corregir su referencia", async () => {
  const db = new Database(initial());
  const invoice = await run(db, "issueSale", sale());
  const advance = await run(db, "advance", { clientId: "a", amount: 100, bankAccountId: "bank", date: "2026-10-01" });
  await run(db, "applyAdvance", { advanceId: advance.id, chargeId: `chg-inv-${invoice.id}`, amount: 60 });
  const change = { movementId: advance.movementId, expectedVersion: 1, expectedOriginVersion: db.row("clientAdvances", advance.id).version,
    date: "2026-10-01", amount: 100, bankAccountId: "bank", method: "transferencia", reference: "000456", reason: "Referencia bancaria correcta" };
  await assert.rejects(run(db, "voidReceivedPayment", change), /aplicaciones/);
  await assert.rejects(run(db, "editReceivedPayment", { ...change, amount: 59 }), /ya aplicado/);
  await run(db, "editReceivedPayment", change);
  assert.equal(db.row("financialMovements", advance.movementId).referenceNumber, "000456");
  assert.equal(db.row("financialMovements", advance.movementId).correctionReason, change.reason);
  assert.equal(db.row("clientAdvances", advance.id).remaining, 40);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1100);
});

test("Se puede corregir la referencia de un cobro desaplicado conservando el ingreso y su saldo a favor", async () => {
  const db = new Database(initial());
  const invoice = await run(db, "issueSale", sale());
  const chargeId = `chg-inv-${invoice.id}`;
  const payment = await run(db, "payCharge", { chargeId, amount: 30, bankAccountId: "bank", date: "2026-10-20" });
  await run(db, "reverseApplication", { chargeId, paymentId: payment.id });
  const data = { movementId: payment.movementId, expectedVersion: 1, expectedOriginVersion: db.row("monthlyCharges", chargeId).version,
    date: payment.date, amount: 30, bankAccountId: "bank", method: "transferencia", reference: "000456", reason: "Referencia del extracto" };
  await assert.rejects(run(db, "voidReceivedPayment", data), /desaplicó/);
  await assert.rejects(run(db, "editReceivedPayment", { ...data, amount: 31 }), /desaplicó/);
  await run(db, "editReceivedPayment", data);
  assert.equal(db.row("financialMovements", payment.movementId).referenceNumber, "000456");
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1030);
  assert.equal(db.row("clientAdvances", `released-${payment.id}`).remaining, 30);
  assert.equal(db.row("monthlyCharges", chargeId).balanceRemaining, 115);
});

test("Desde Anticipos se corrige y anula un saldo liberado sobre el ingreso original", async () => {
  const db = new Database(initial());
  const invoice = await run(db, "issueSale", sale());
  const chargeId = `chg-inv-${invoice.id}`;
  const payment = await run(db, "payCharge", { chargeId, amount: 30, bankAccountId: "bank", date: "2026-10-20" });
  await run(db, "reverseApplication", { chargeId, paymentId: payment.id });
  const id = `released-${payment.id}`;
  const changes = { id, expectedVersion: 1, clientId: "a", amount: 25, bankAccountId: "bank2", method: "transferencia",
    date: payment.date, reference: "000591", reason: "Importe y cuenta del extracto" };
  await run(db, "editAdvance", changes);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1000);
  assert.equal(db.row("bankAccounts", "bank2").currentBalance, 25);
  assert.equal(db.row("clientAdvances", id).remaining, 25);
  assert.equal(db.row("clientAdvances", id).correctionReason, changes.reason);
  assert.equal(db.row("financialMovements", payment.movementId).referenceNumber, "000591");
  assert.equal(db.row("monthlyCharges", chargeId).balanceRemaining, 115);
  assert.equal(db.row("paymentApplications", payment.id).amount, 30);
  assert.equal(db.row("paymentApplications", payment.id).status, "reversed");
  assert.equal(db.row("billingInvoices", invoice.id).total, 115);
  await assert.rejects(run(db, "editAdvance", changes), /cambió/);

  const voiding = { id, expectedVersion: 2, reason: "Registro duplicado" };
  const operationId = randomUUID();
  await run(db, "voidAdvance", voiding, operationId);
  await run(db, "voidAdvance", voiding, operationId);
  assert.equal(db.row("bankAccounts", "bank2").currentBalance, 0);
  assert.equal(db.row("clientAdvances", id).status, "anulado");
  assert.equal(db.row("monthlyCharges", chargeId).balanceRemaining, 115);
  assert.equal(db.row("financialMovements", payment.movementId).status, "anulado");
  assert.equal(db.list("financialMovements").length, 1);
});

test("El saldo liberado y reaplicado permite corregir su referencia pero protege el abono y el banco", async () => {
  const db = new Database(initial());
  const first = await run(db, "issueSale", sale());
  const second = await run(db, "issueSale", sale());
  const chargeId = `chg-inv-${first.id}`, targetId = `chg-inv-${second.id}`;
  const payment = await run(db, "payCharge", { chargeId, amount: 30, bankAccountId: "bank", date: "2026-10-20" });
  await run(db, "reverseApplication", { chargeId, paymentId: payment.id });
  const id = `released-${payment.id}`;
  await run(db, "applyAdvance", { advanceId: id, chargeId: targetId, amount: 20 });
  const changes = { id, expectedVersion: 2, clientId: "a", amount: 30, bankAccountId: "bank", method: "transferencia",
    date: payment.date, reference: "000700", reason: "Referencia corregida" };
  const before = structuredClone([...db.rows]);
  await assert.rejects(run(db, "voidAdvance", changes), /aplicaciones|devoluciones/);
  await assert.rejects(run(db, "editAdvance", { ...changes, bankAccountId: "bank2" }), /aplicaciones|devoluciones/);
  assert.deepEqual([...db.rows], before);
  await run(db, "editAdvance", changes);
  assert.equal(db.row("clientAdvances", id).remaining, 10);
  assert.equal(db.row("monthlyCharges", targetId).paidAmount, 20);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1030);
  assert.equal(db.row("financialMovements", payment.movementId).referenceNumber, "000700");
});

test("Una nota administrativa histórica admite servicios asignados y mantiene secuencial y período de cartera", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-15T17:00:00Z") });
  const service = { id: "svc", clientId: "a", inventoryProductId: "srv", planId: "srv", status: "activo", lastBilledPeriod: "2026-11" };
  const db = new Database({ ...initial(), clientServices: [service] });
  const november = await run(db, "issueSale", sale("a", { date: "2026-11-15" }));
  const october = await run(db, "issueSale", sale("a", { administrativePeriod: "2026-10" }));
  assert.equal(november.documentNumber, "010-001-000000001");
  assert.equal(october.documentNumber, "010-001-000000002");
  assert.equal(october.date, "2026-10-01");
  assert.equal(db.row("sequences", "nota_venta_010-001").lastDate, "2026-11-15");
  const charge = db.list("monthlyCharges").find(row => row.invoiceId === october.id);
  assert.equal(charge.month, 10); assert.equal(charge.year, 2026);
  assert.equal(charge.balanceRemaining, 115);
  assert.equal(db.row("clientServices", "svc").lastBilledPeriod, "2026-11");
  assert.equal(db.list("billingPeriods").length, 0);
  await assert.rejects(run(db, "issueSale", sale("a", { administrativePeriod: "2026-13" })), /mes válido/);
});

test("Una empresa con RUC fuera del algoritmo antiguo se registra sin depender de una marca del navegador", async () => {
  const db = new Database(initial());
  const client = { businessName: "EMPRESA QA", identificationType: "RUC", identificationNumber: "1790010938001", email: "qa@example.test", phone: "0990000000", address: "QA", status: "activo", sriValidated: false };
  const result = await run(db, "createClient", { client });
  assert.equal(result.identificationNumber, client.identificationNumber);
  await assert.rejects(run(db, "createClient", { client }), /Ya existe/);
  await assert.rejects(run(db, "createClient", { client: { ...client, identificationNumber: "1790010938000", sriValidated: true } }));
});

test("El catálogo conserva la precisión del precio con IVA al crear y editar un servicio", async () => {
  const db = new Database(initial());
  const product = await run(db, "createProduct", { name: "Tarifa cerrada", sku: "CLOSED", type: "servicio", unit: "servicio", salePrice: 130.434783, salePriceConIva: 150, ivaRate: 15, baseCost: 0, status: "activo", taxMode: "EXCLUIDO", minStock: 0, tracksStock: false });
  assert.equal(product.salePriceConIva, 150);
  const invoice = await run(db, "issueSale", sale("a", { items: [{ ...sale().items[0], productId: product.id, unitPrice: product.salePrice }] }));
  assert.equal(invoice.total, 150);
  await run(db, "editProduct", { id: product.id, salePrice: 121.73913, salePriceConIva: 140 });
  assert.equal(db.row("inventoryProducts", product.id).salePriceConIva, 140);
});

test("El servidor cobra 150 exactos con tarifa precisa y permite emitir octubre postpago manualmente sin duplicarlo", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-15T17:00:00Z") });
  const base = 130.434783;
  const service = { id: "svc", clientId: "a", inventoryProductId: "srv", planId: "srv", planName: "QA", status: "activo",
    contractStartDate: "2026-10-01", cycleAnchor: "calendario", billingFrequency: "mensual", billingType: "postpago", customPrice: base, ivaRate: 15 };
  const db = new Database({ ...initial(), clientServices: [service] });
  const selection = { clientId: "a", serviceIds: ["svc"], month: 10, year: 2026, expectedTotal: 150 };
  const invoice = await run(db, "recur", selection);
  assert.equal(invoice.total, 150); assert.equal(invoice.ivaTotal, 19.57);
  assert.equal(invoice.items[0].periodStart, "2026-10-01");
  assert.equal(db.list("monthlyCharges")[0].total, 150);
  await assert.rejects(run(db, "recur", selection), /ya fue emitido/);
  const charge = db.list("monthlyCharges")[0];
  await run(db, "payCharge", { chargeId: charge.id, amount: 150, method: "Transferencia", bankAccountId: "bank", date: "2026-10-15" });
  assert.equal(db.row("monthlyCharges", charge.id).balanceRemaining, 0);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1150);
});

test("Emitir octubre después de noviembre no retrocede el contrato ni duplica períodos", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-15T17:00:00Z") });
  const service = { id: "svc", clientId: "a", inventoryProductId: "srv", planId: "srv", planName: "QA", status: "activo", contractStartDate: "2026-10-01", cycleAnchor: "calendario", billingFrequency: "mensual", billingType: "postpago", customPrice: 100, ivaRate: 15 };
  const db = new Database({ ...initial(), clientServices: [service] });
  const issue = (month: number) => run(db, "recur", { clientId: "a", serviceIds: ["svc"], month, year: 2026, expectedTotal: 115 });
  await issue(11);
  const november = db.row("clientServices", "svc");
  const october = await issue(10);
  const latest = db.row("clientServices", "svc");
  assert.equal(latest.lastBilledPeriod, "2026-11");
  assert.equal(latest.lastBilledInvoiceId, november.lastBilledInvoiceId);
  assert.equal(latest.nextRenewalDate, "2027-01-01");
  assert.equal(db.list("monthlyCharges").find(charge => charge.invoiceId === october.id).month, 10);
  await assert.rejects(issue(10), /ya fue emitido/);
});

test("Un vendedor sin permiso de precios o descuentos conserva la tarifa de catálogo en el servidor",async()=>{
  const db=new Database(initial());
  const operator:UserProfile={...user,role:"ventas",modulePermissions:{ventas:{enabled:true,submodules:{notas_venta:true,nueva_venta:true,cotizaciones:true,recurrentes:true},actions:{canCreateInvoice:true,canEditPrices:false,canApplyDiscounts:false}}}};
  const execute=(data:Record<string,any>)=>executeCommercial(operator,{action:"issueSale",data,operationId:randomUUID()},db as unknown as Firestore);
  await assert.rejects(execute(sale("a",{items:[{...sale().items[0],unitPrice:90}]})),{status:403});
  await assert.rejects(execute(sale("a",{items:[{...sale().items[0],discount:1}]})),{status:403});
  await assert.rejects(execute(sale("a",{items:[{...sale().items[0],productId:undefined,unitPrice:1}]})),{status:403});
  await assert.rejects(execute(sale("a",{items:[{...sale().items[0],unitPrice:100.000001}]})),{status:403});
  assert.equal(db.list("billingInvoices").length,0);
  const invoice=await execute(sale());assert.equal(invoice.total,115);
});
test("Editar productos y administrar bancos requieren sus acciones propias",async()=>{
  const db=new Database(initial());const operator:UserProfile={...user,role:"admin",modulePermissions:{inventarios:{enabled:true,actions:{canEditProduct:true,canChangePrices:false} as any,submodules:{} as any},finanzas:{enabled:true,submodules:{} as any,actions:{canManageBankAccounts:false,canTransferFunds:false} as any}}};
  await assert.rejects(executeCommercial(operator,{action:"editProduct",data:{id:"srv",salePrice:120},operationId:randomUUID()},db as unknown as Firestore),{status:403});
  for(const action of ["createBank","editBank","adjustBank","transfer"] as const) await assert.rejects(executeCommercial(operator,{action,data:{},operationId:randomUUID()},db as unknown as Firestore),{status:403});
  assert.equal(db.row("inventoryProducts","srv").salePrice,100);assert.equal(db.row("bankAccounts","bank").currentBalance,1000);
});

const expensePayload = (extra = {}) => ({ supplierName: "BENEFICIARIO QA", bankAccountId: "bank", category: "mantenimiento",
  amount: 100, expenseDate: "2026-11-07", description: "Gasto manual QA", paymentMethod: "transferencia", ...extra });

test("Corregir y eliminar un anticipo ajusta su ingreso original sin registrar una devolución ficticia", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T17:00:00Z") });
  const db = new Database(initial());
  const advance = await run(db, "advance", { clientId: "a", amount: 100, date: "2026-11-01", bankAccountId: "bank", method: "Transferencia" });
  const edit = { id: advance.id, clientId: "a", amount: 80, date: "2026-11-02", bankAccountId: "bank", method: "Transferencia", reference: "CORREGIDO", expectedVersion: 1 };
  await run(db, "editAdvance", edit);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1080);
  assert.equal(db.row("clientAdvances", advance.id).remaining, 80);
  await assert.rejects(run(db, "editAdvance", edit), /cambió/);
  await run(db, "editAdvance", { ...edit, bankAccountId: "bank2", expectedVersion: 2 });
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1000);
  assert.equal(db.row("bankAccounts", "bank2").currentBalance, 80);
  assert.equal(db.list("financialMovements").length, 1);
  const operationId = randomUUID();
  await run(db, "voidAdvance", { id: advance.id, expectedVersion: 3 }, operationId);
  await run(db, "voidAdvance", { id: advance.id, expectedVersion: 3 }, operationId);
  assert.equal(db.row("bankAccounts", "bank2").currentBalance, 0);
  assert.ok(db.row("clientAdvances", advance.id).deletedAt);
  assert.equal(db.row("financialMovements", advance.movementId).status, "anulado");
  assert.equal(summarizeCash(db.list("financialMovements")).totalIngresos, 0);
  assert.equal(summarizeCash(db.list("financialMovements")).totalEgresos, 0);
});

test("La corrección conserva aplicaciones, bloquea reducir lo consumido y permite borrar tras revertir abonos", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T17:00:00Z") });
  const db = new Database(initial());
  const advance = await run(db, "advance", { clientId: "a", amount: 100, date: "2026-11-01", bankAccountId: "bank" });
  await run(db, "issueSale", sale());
  const charge = db.list("monthlyCharges")[0];
  const payment = await run(db, "applyAdvance", { advanceId: advance.id, chargeId: charge.id, amount: 69, date: "2026-11-07" });
  const edit = { id: advance.id, clientId: "a", amount: 110, date: "2026-11-01", bankAccountId: "bank" };
  await assert.rejects(run(db, "voidAdvance", { id: advance.id }), /Revierte primero/);
  await assert.rejects(run(db, "editAdvance", { ...edit, amount: 68 }), /ya aplicado/);
  await assert.rejects(run(db, "editAdvance", { ...edit, clientId: "b" }), /cambiar el cliente/);
  await assert.rejects(run(db, "editAdvance", { ...edit, date: "2026-11-08" }), /posterior a un abono/);
  await run(db, "editAdvance", edit);
  assert.equal(db.row("clientAdvances", advance.id).remaining, 41);
  assert.equal(db.row("monthlyCharges", charge.id).paidAmount, 69);
  await run(db, "reverseApplication", { chargeId: charge.id, paymentId: payment.id });
  assert.equal(db.row("clientAdvances", advance.id).remaining, 110);
  await run(db, "voidAdvance", { id: advance.id });
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1000);
});

test("Las correcciones de anticipos no permiten saldo negativo ni dejan efectos a medias al fallar", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T17:00:00Z") });
  const db = new Database(initial());
  const advance = await run(db, "advance", { clientId: "a", amount: 100, date: "2026-11-01", bankAccountId: "bank" });
  const before = structuredClone([...db.rows]); db.failCommit = true;
  await assert.rejects(run(db, "editAdvance", { id: advance.id, clientId: "a", amount: 90, date: "2026-11-01", bankAccountId: "bank" }), /Injected/);
  await assert.rejects(run(db, "voidAdvance", { id: advance.id }), /Injected/);
  assert.deepEqual([...db.rows], before); db.failCommit = false;
  db.row("bankAccounts", "bank").currentBalance = 20;
  await assert.rejects(run(db, "voidAdvance", { id: advance.id }), /sin saldo suficiente/);
  assert.equal(db.row("clientAdvances", advance.id).remaining, 100);
  await assert.rejects(run(db, "advance", { clientId: "a", amount: 50, date: "2026-11-20", bankAccountId: "bank" }), /futura/);
});

test("El costo de venta se captura en servidor y una edición no acepta costos falsificados", async () => {
  const db = new Database(initial()); db.row("inventoryProducts", "srv").baseCost = 25;
  const invoice = await run(db, "issueSale", sale("a", { items: [{ id: "line", productId: "srv", name: "Servicio QA", quantity: 2, unitPrice: 100, ivaRate: 15, costTotalSnapshot: 999 }] }));
  assert.equal(invoice.items[0].costTotalSnapshot, 50);
  db.row("inventoryProducts", "srv").baseCost = 40;
  await run(db, "editSale", { id: invoice.id, updates: { items: [{ ...invoice.items[0], unitPrice: 110, costUnitSnapshot: 500, costTotalSnapshot: 1000 }] } });
  assert.equal(db.row("billingInvoices", invoice.id).items[0].costUnitSnapshot, 25);
  assert.equal(db.row("billingInvoices", invoice.id).items[0].costTotalSnapshot, 50);
});

test("El cobro aplica varios anticipos en una operación sin repetir el ingreso y la anulación restaura su saldo", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T17:00:00Z") });
  const db = new Database(initial());
  const first = await run(db, "advance", { clientId: "a", amount: 60, date: "2026-11-01", bankAccountId: "bank" });
  const second = await run(db, "advance", { clientId: "a", amount: 40, date: "2026-11-02", bankAccountId: "bank" });
  const other = await run(db, "advance", { clientId: "b", amount: 500, date: "2026-11-01", bankAccountId: "bank" });
  const invoice = await run(db, "issueSale", sale("a", { date: "2026-11-09", creditDueDate: "2026-12-09", creditNotes: "Acuerdo de cobranza QA" }));
  const charge = db.list("monthlyCharges")[0];
  assert.equal(charge.notes, "Acuerdo de cobranza QA");
  assert.equal(charge.maxPaymentDate, "2026-12-09");
  const cashBefore = summarizeCash(db.list("financialMovements"));
  const bankBefore = db.row("bankAccounts", "bank").currentBalance;
  db.row("bankAccounts", "bank").status = "inactiva";
  const operationId = randomUUID(), data = { chargeId: charge.id, amount: 100, date: "2026-11-09", notes: "Aplicación confirmada" };
  await run(db, "applyClientCredit", data, operationId);
  await run(db, "applyClientCredit", data, operationId);
  assert.equal(db.row("monthlyCharges", charge.id).paidAmount, 100);
  assert.equal(db.row("monthlyCharges", charge.id).balanceRemaining, 15);
  assert.equal(db.row("monthlyCharges", charge.id).payments.length, 2);
  assert.equal(db.row("clients", "a").currentBalance, 15);
  assert.equal(db.row("clientAdvances", first.id).remaining, 0);
  assert.equal(db.row("clientAdvances", second.id).remaining, 0);
  assert.equal(db.row("clientAdvances", other.id).remaining, 500);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, bankBefore);
  assert.deepEqual(summarizeCash(db.list("financialMovements")), cashBefore);
  assert.equal(db.list("payments").length, 2);
  assert.equal(db.list("paymentApplications").length, 2);
  assert.equal(db.row("operationLog", operationId).type, "applyClientCredit");
  await run(db, "cancelSale", { id: invoice.id });
  assert.equal(db.row("clientAdvances", first.id).remaining, 60);
  assert.equal(db.row("clientAdvances", second.id).remaining, 40);
  assert.equal(db.row("clients", "a").currentBalance, 0);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, bankBefore);
});

test("Los anticipos permiten abonos parciales y se validan nuevamente al confirmar", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T17:00:00Z") });
  const db = new Database(initial());
  const first = await run(db, "advance", { clientId: "a", amount: 40, date: "2026-11-01", bankAccountId: "bank" });
  const second = await run(db, "advance", { clientId: "a", amount: 50, date: "2026-11-02", bankAccountId: "bank" });
  await assert.rejects(run(db, "issueSale", sale("a", { date: "2026-11-09", creditDueDate: "2026-11-08" })), /vencimiento/);
  await run(db, "issueSale", sale("a", { date: "2026-11-09" }));
  const charge = db.list("monthlyCharges")[0];
  const command = (amount: number, date = "2026-11-09") => run(db, "applyClientCredit", { chargeId: charge.id, amount, date });
  await assert.rejects(command(91), /saldo a favor/);
  await assert.rejects(command(70, "2026-11-01"), /anterior al anticipo/);
  await assert.rejects(command(70, "2026-11-20"), /futura/);
  const before = structuredClone([...db.rows]);
  db.failCommit = true;
  await assert.rejects(command(70), /Injected/);
  assert.deepEqual([...db.rows], before);
  db.failCommit = false;
  const results = await Promise.allSettled([command(70), command(70)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(db.row("clientAdvances", first.id).remaining, 0);
  assert.equal(db.row("clientAdvances", second.id).remaining, 20);
  assert.equal(db.row("monthlyCharges", charge.id).balanceRemaining, 45);
  const restricted: UserProfile = { ...user, role: "finanzas", permissions: ["manage_finance"], modulePermissions: { finanzas: { enabled: true, submodules: { movimientos: true, bancos: true, cuentas_por_cobrar: true, cuentas_por_pagar: true, reportes: true }, actions: { canViewBankBalances: false, canRegisterReceipts: false, canRegisterExpenses: false, canCancelPayments: false, canExportReports: false } } } };
  await assert.rejects(executeCommercial(restricted, { action: "applyClientCredit", operationId: randomUUID(), data: { chargeId: charge.id, amount: 20 } }, db as unknown as Firestore), /autorización/);
});

test("Editar gastos corrige banco, movimiento y reportes sin duplicar ingresos ni salidas", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-07T17:00:00Z") });
  const seed = initial();
  seed.bankAccounts[1].currentBalance = 300;
  const db = new Database(seed);
  const expense = await run(db, "expense", expensePayload());
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 900);
  await run(db, "editExpense", { ...expensePayload({ amount: 60, supplierId: "supplier", invoiceNumber: "REF-1", expenseDate: "2026-11-06", description: "Valor corregido" }), id: expense.id, expectedVersion: 1 });
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 940);
  assert.equal(db.row("expenses", expense.id).supplierName, "PROVEEDOR QA");
  assert.equal(db.row("expenses", expense.id).supplierRuc, "QA-111");
  const movement = db.row("financialMovements", expense.movementId);
  assert.equal(movement.amount, 60);
  assert.equal(movement.date, "2026-11-06");
  assert.equal(movement.referenceNumber, "REF-1");
  assert.equal(movement.description, "Valor corregido");
  const operationId = randomUUID();
  const changes = { ...expensePayload({ bankAccountId: "bank2", amount: 80.25 }), id: expense.id, expectedVersion: 2 };
  await run(db, "editExpense", changes, operationId);
  await run(db, "editExpense", changes, operationId);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1000);
  assert.equal(db.row("bankAccounts", "bank2").currentBalance, 219.75);
  assert.equal(db.list("financialMovements").length, 1);
  assert.equal(db.row("financialMovements", expense.movementId).bankAccountId, "bank2");
  assert.equal(db.row("financialMovements", expense.movementId).referenceNumber, "");
  assert.equal(db.row("expenses", expense.id).supplierId, undefined);
  assert.equal(db.row("expenses", expense.id).supplierRuc, undefined);
  assert.equal(summarizeOperatingExpenses(db.list("expenses")).total, 80.25);
  assert.equal(summarizeCash(db.list("financialMovements")).totalIngresos, 0);
  assert.equal(summarizeCash(db.list("financialMovements")).totalEgresos, 80.25);
  assert.equal(db.row("operationLog", operationId).type, "editExpense");
  assert.equal(db.row("operationLog", operationId).effects.length, 4);
});

test("Eliminar un gasto restaura una sola vez su cuenta y lo excluye de caja y gastos conservando auditoría", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-07T17:00:00Z") });
  const db = new Database(initial());
  const expense = await run(db, "expense", expensePayload());
  db.row("bankAccounts", "bank").status = "inactiva";
  const operationId = randomUUID();
  await Promise.all([run(db, "deleteExpense", { id: expense.id, expectedVersion: 1 }, operationId), run(db, "deleteExpense", { id: expense.id, expectedVersion: 1 })]);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1000);
  assert.equal(db.row("expenses", expense.id).status, "anulado");
  assert.equal(db.row("financialMovements", expense.movementId).status, "anulado");
  assert.equal(db.list("financialMovements").length, 1);
  assert.equal(summarizeOperatingExpenses(db.list("expenses")).total, 0);
  assert.equal(summarizeCash(db.list("financialMovements")).totalIngresos, 0);
  assert.equal(summarizeCash(db.list("financialMovements")).totalEgresos, 0);
  assert.ok(db.row("operationLog", operationId));
  assert.equal(db.row("expenses", expense.id).cancelledBy, user.uid);
  await assert.rejects(run(db, "editExpense", { ...expensePayload(), id: expense.id }), /ya fue eliminado/);
});

test("La corrección de gastos valida permisos, versión, saldo y vínculo y revierte fallos de forma atómica", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-07T17:00:00Z") });
  const db = new Database(initial());
  const expense = await run(db, "expense", expensePayload());
  const edit = (extra = {}) => run(db, "editExpense", { ...expensePayload(), id: expense.id, expectedVersion: 1, ...extra });
  await assert.rejects(edit({ expectedVersion: 0 }), /Otro usuario/);
  await assert.rejects(edit({ amount: 1001 }), /Saldo insuficiente/);
  await assert.rejects(edit({ amount: 0 }), /mayor que cero/);
  await assert.rejects(edit({ expenseDate: "2026-11-20" }), /futura/);
  await assert.rejects(edit({ bankAccountId: "missing" }), /inexistente/);
  const restricted: UserProfile = { ...user, role: "finanzas", permissions: ["manage_finance"], modulePermissions: { finanzas: { enabled: true, submodules: { movimientos: true, bancos: true, cuentas_por_cobrar: true, cuentas_por_pagar: true, reportes: true }, actions: { canViewBankBalances: false, canRegisterReceipts: false, canRegisterExpenses: false, canCancelPayments: false, canExportReports: false } } } };
  for (const action of ["editExpense", "deleteExpense"] as const) {
    await assert.rejects(executeCommercial(restricted, { action, operationId: randomUUID(), data: { ...expensePayload(), id: expense.id } }, db as unknown as Firestore), /autorización/);
  }
  const before = structuredClone([...db.rows]);
  db.failCommit = true;
  await assert.rejects(edit({ amount: 50 }), /Injected/);
  await assert.rejects(run(db, "deleteExpense", { id: expense.id }), /Injected/);
  assert.deepEqual([...db.rows], before);
  db.failCommit = false;
  db.row("financialMovements", expense.movementId).amount = 5;
  await assert.rejects(edit(), /conciliación/);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 900);
});

test("El gasto vincula al proveedor, conserva la referencia y usa solo categorías activas", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T17:00:00Z") });
  const db = new Database({ ...initial(), suppliers: [{ id: "supplier-qa", razonSocial: "Proveedor guardado", ruc: "1700000000001", status: "activo" }] });
  const firestore = db as unknown as Firestore;
  await save(user, "expenseCategories", { name: "Movilización", active: true }, "travel", undefined, firestore);
  const expense = await run(db, "expense", { supplierId: "supplier-qa", supplierName: "Texto no canónico", expenseDate: "2026-11-06",
    description: "Visita técnica", invoiceNumber: "REF-12", category: "travel", amount: 30, bankAccountId: "bank", paymentMethod: "transferencia" });
  assert.equal(expense.supplierName, "Proveedor guardado");
  assert.equal(expense.supplierRuc, "1700000000001");
  assert.equal(db.row("financialMovements", expense.movementId).referenceNumber, "REF-12");
  await save(user, "expenseCategories", { name: "Movilización técnica", active: false }, "travel", undefined, firestore);
  assert.equal(expenseCategoriesWithDefaults(db.list("expenseCategories")).find(item => item.id === "travel")?.name, "Movilización técnica");
  assert.equal(db.row("expenses", expense.id).category, "travel");
  await assert.rejects(run(db, "expense", { ...expense, amount: 5 }), /categoría de gasto activa/);
  assert.equal(db.list("financialMovements").length, 1);
});

test("Numeración de soporte asigna TK correlativos sin cambiar las referencias del historial", async () => {
  const ticket = { clientId: "a", title: "Ticket QA", description: "Incidencia de prueba", status: "abierto", priority: "media", department: "soporte_tecnico" };
  const database = new Database({ ...initial(), tickets: [
    { ...ticket, id: "old-2", ticketNumber: "TCK-old-2", createdAt: "2026-11-05T10:00:00Z", messages: [{ id: "m" }] },
    { ...ticket, id: "old-1", ticketNumber: "TCK-old-1", createdAt: "2026-11-05T09:00:00Z" },
  ] });
  const db = database as unknown as Firestore;
  assert.deepEqual(await numberHistoricalTickets(db, user), { updated: 2, remaining: 0 });
  assert.deepEqual(await numberHistoricalTickets(db, user), { updated: 0, remaining: 0 });
  assert.equal(database.row("tickets", "old-1").ticketNumber, "TK-001");
  assert.equal(database.row("tickets", "old-2").previousTicketNumber, "TCK-old-2");
  assert.equal(database.row("tickets", "old-2").messages[0].id, "m");
  const created = await Promise.all(["new-1", "new-2"].map(id => save(user, "tickets", { ...ticket, ticketNumber: "TK-001" }, id, undefined, db)));
  assert.deepEqual(created.map(row => row.ticketNumber).sort(), ["TK-003", "TK-004"]);
  await assert.rejects(save(user, "tickets", { status: "resuelto", messages: [{ body: "Falsa", isInternal: false }] }, "new-1", undefined, db), /formulario de respuesta/);
  assert.equal(requiresPublicTicketReply("abierto", "resuelto", { body: " ", isInternal: false }), true);
  assert.equal(requiresPublicTicketReply("abierto", "resuelto", { body: "Nota", isInternal: true }), true);
  assert.equal(requiresPublicTicketReply("abierto", "resuelto", { body: "Respuesta al cliente", isInternal: false }), false);
});

test("Un reintento de creación de ticket recupera el mismo número sin editarlo ni consumir otro correlativo", async () => {
  const database = new Database(initial());
  const db = database as unknown as Firestore;
  const ticket = { clientId: "a", title: "Alerta operativa", description: "Revisar el enlace de prueba.", status: "abierto", priority: "media" };
  const attempt = "dc310791-4327-4de9-97a2-4bfd371d0e31";
  const id = `tck-${attempt}`;
  const submit = (payload = ticket) => save(user, "tickets", payload, id, undefined, db, attempt);
  const [first, repeated] = await Promise.all([submit(), submit()]);
  assert.deepEqual(repeated, first);
  assert.equal(database.list("tickets").length, 1);
  assert.equal(database.list("operationLog").length, 1);
  assert.equal(database.row("sequences", "supportTickets").value, 1);

  const updated = await save(user, "tickets", { status: "en_progreso" }, id, first.version, db);
  assert.deepEqual(await submit(), updated);
  await assert.rejects(submit({ ...ticket, description: "Otro contenido para el mismo intento." }), { status: 409 });
  const separateAttempt = "6a1de846-992d-4c24-9aee-60af409b6932";
  const separate = await save(user, "tickets", ticket, `tck-${separateAttempt}`, undefined, db, separateAttempt);
  assert.equal(separate.ticketNumber, "TK-002");
});

test("Los departamentos de soporte se archivan conservando los tickets y sus permisos de gestión", async () => {
  const database = new Database(initial());
  const db = database as unknown as Firestore;
  const technician: UserProfile = { ...user, role: "tecnico", permissions: ["manage_tickets"] };
  await assert.rejects(save(technician, "ticketDepartments", { name: "Red", active: true }, "dept-red", undefined, db), /administrar departamentos/);
  await save(user, "ticketDepartments", { name: "Red", active: true }, "dept-red", undefined, db);
  const ticket = { clientId: "a", title: "Ticket QA", description: "Incidencia de prueba", status: "abierto", priority: "media", department: "dept-red" };
  await save(technician, "tickets", ticket, "first", undefined, db);
  await save(user, "ticketDepartments", { active: false }, "dept-red", undefined, db);
  await assert.rejects(save(technician, "tickets", ticket, "second", undefined, db), /departamento de soporte activo/);
  await save(technician, "tickets", { priority: "alta" }, "first", undefined, db);
  assert.equal(database.row("tickets", "first").department, "dept-red");
});

test("catalog creation persists the chosen category, product type and initial stock atomically", async () => {
  const db = new Database({ ...initial(), inventoryCategories: [
    { id: "equipment", name: "Equipos QA", itemType: "producto" }, { id: "technical", name: "Servicios QA", itemType: "servicio" },
  ], inventoryWarehouses: [{ id: "warehouse", name: "Bodega QA", status: "activo" }] });
  const product = await run(db, "createProduct", { name: "Producto QA", sku: "PRD-QA", type: "producto", categoryId: "equipment", categoryName: "Nombre no canónico",
    unit: "unidad", salePrice: 50, baseCost: 0, ivaRate: 15, tracksStock: true, stockByWarehouse: { warehouse: 3 }, status: "activo" });
  const saved = db.row("inventoryProducts", product.id);
  assert.equal(saved.type, "producto"); assert.equal(saved.categoryId, "equipment"); assert.equal(saved.categoryName, "Equipos QA");
  assert.equal(saved.stock, 3); assert.equal(saved.stockByWarehouse.warehouse, 3); assert.equal(saved.baseCost, 0);
  assert.equal(db.list("inventoryKardex").length, 1); assert.equal(db.list("inventoryKardex")[0].entryQuantity, 3);
  assert.equal(db.list("operationLog").length, 1);
});

test("service and untracked product preserve distinct types without creating stock movements", async () => {
  const db = new Database({ ...initial(), inventoryCategories: [{ id: "technical", name: "Servicios QA", itemType: "servicio" }, { id: "both", name: "General QA", itemType: "ambos" }] });
  const service = await run(db, "createProduct", { name: "Servicio QA nuevo", sku: "SRV-NEW", type: "servicio", categoryId: "technical", unit: "servicio",
    salePrice: 20, baseCost: 0, ivaRate: 0, tracksStock: false, stockByWarehouse: {}, status: "activo" });
  const product = await run(db, "createProduct", { name: "Producto sin control", sku: "PRD-UNTRACKED", type: "producto", categoryId: "both", unit: "unidad",
    salePrice: 30, baseCost: 0, ivaRate: 0, tracksStock: false, stockByWarehouse: {}, status: "activo" });
  assert.equal(db.row("inventoryProducts", service.id).type, "servicio"); assert.equal(db.row("inventoryProducts", service.id).categoryId, "technical");
  assert.equal(db.row("inventoryProducts", service.id).stock, 0); assert.equal(db.row("inventoryProducts", service.id).unit, "servicio");
  assert.equal(db.row("inventoryProducts", product.id).type, "producto"); assert.equal(db.row("inventoryProducts", product.id).categoryId, "both");
  assert.equal(db.list("inventoryKardex").length, 0);
});

test("incompatible category fails without catalog records, stock or operation log writes", async () => {
  const db = new Database({ ...initial(), inventoryCategories: [{ id: "equipment", name: "Equipos QA", itemType: "producto" }] });
  const before = JSON.stringify([...db.rows]);
  await assert.rejects(run(db, "createProduct", { name: "Servicio incompatible", sku: "SRV-INVALID", type: "servicio", categoryId: "equipment", salePrice: 20, baseCost: 0, ivaRate: 0, tracksStock: false }), /Categoría incompatible/);
  assert.equal(JSON.stringify([...db.rows]), before);
});

test("R03: every registered operational collection has a persistence schema; operationLog is read-only",()=>{
  const names=Object.keys(collectionPermissions);assert.ok(names.length>=47);
  for(const name of names.filter(n=>n!=="operationLog"))assert.ok(schemas[name],`Missing schema: ${name}`);
  assert.ok(schemas.suppliers.safeParse({ruc:"1790000000001",razonSocial:"QA",email:"",status:"activo"}).success);
  assert.ok(schemas.purchaseInvoices.safeParse({supplierId:"s",documentNumber:"QA",date:"2026-10-01",total:115,paymentStatus:"pendiente"}).success);
  assert.ok(schemas.inventoryProducts.safeParse({name:"QA",sku:"QA",stock:0,salePrice:0}).success);
});
test("R08/R09/R11: concurrent emission uses unique series, one debt each, and no implicit subscriptions",async()=>{
  const db=new Database(initial());
  const invoices=await Promise.all([run(db,"issueSale",sale()),run(db,"issueSale",sale("b"))]);
  assert.equal(new Set(invoices.map(i=>i.documentNumber)).size,2);assert.equal(db.list("monthlyCharges").length,2);assert.equal(db.list("clientServices").length,0);
  assert.equal(db.row("clients","a").currentBalance,115);assert.equal(db.list("operationLog").length,2);
});
test("R04: a lost response retried with the same operation returns the committed result",async()=>{
  const db=new Database(initial()), operation=randomUUID();const first=await run(db,"issueSale",sale(),operation),retry=await run(db,"issueSale",sale(),operation);
  assert.equal(first.id,retry.id);assert.equal(db.list("billingInvoices").length,1);
  await assert.rejects(run(db,"issueSale",sale("b"),operation),/otros datos/);
});
test("R12/R14: partial payment and cancellation preserve cash, release credit, and isolate another client",async()=>{
  const db=new Database(initial());const a=await run(db,"issueSale",sale()), b=await run(db,"issueSale",sale("b"));
  await run(db,"payCharge",{chargeId:`chg-inv-${a.id}`,amount:50,method:"efectivo",bankAccountId:"bank"});
  assert.equal(db.row("clients","a").currentBalance,65);assert.equal(db.row("bankAccounts","bank").currentBalance,1050);
  await run(db,"cancelSale",{id:a.id});
  assert.equal(db.row("clients","a").currentBalance,0);assert.equal(db.row("clients","b").currentBalance,115);
  assert.equal(db.row("monthlyCharges",`chg-inv-${b.id}`).status,"pendiente");assert.equal(db.row("bankAccounts","bank").currentBalance,1050);
  assert.equal(db.list("clientAdvances")[0].remaining,50);
});
test("R12: overpayment fails without changing debt, bank, or operationLog",async()=>{
  const db=new Database(initial()), invoice=await run(db,"issueSale",sale());const before=JSON.stringify([...db.rows]);
  await assert.rejects(run(db,"payCharge",{chargeId:`chg-inv-${invoice.id}`,amount:200,bankAccountId:"bank"}),/excede/);
  assert.equal(JSON.stringify([...db.rows]),before);
});

test("the server rejects sales for retired customers without recording debt or advancing the sequence", async () => {
  const seed = initial(); seed.clients[0].status = "retirado";
  const db = new Database(seed), before = JSON.stringify([...db.rows]);
  await assert.rejects(run(db, "issueSale", sale()), /Cliente retirado/);
  assert.equal(JSON.stringify([...db.rows]), before);
});
test("R13: an advance is received once, applied once, and cannot cross clients",async()=>{
  const db=new Database(initial()),invoice=await run(db,"issueSale",sale()), advance=await run(db,"advance",{clientId:"a",amount:300,bankAccountId:"bank",method:"efectivo"});
  await run(db,"applyAdvance",{advanceId:advance.id,chargeId:`chg-inv-${invoice.id}`,amount:115});
  assert.equal(db.row("bankAccounts","bank").currentBalance,1300);assert.equal(db.row("clientAdvances",advance.id).remaining,185);assert.equal(db.list("financialMovements").length,1);
  const other=await run(db,"issueSale",sale("b"));await assert.rejects(run(db,"applyAdvance",{advanceId:advance.id,chargeId:`chg-inv-${other.id}`,amount:100}),/otro cliente/);
});

test("advance reversal restores debt and available credit atomically without receiving cash twice", async () => {
  const db = new Database(initial());
  const invoice = await run(db, "issueSale", sale("a", { items: [{ productId: "srv", name: "Servicio QA", quantity: 1, unitPrice: 150, ivaRate: 0 }] }));
  const chargeId = `chg-inv-${invoice.id}`;
  const advance = await run(db, "advance", { clientId: "a", amount: 575, bankAccountId: "bank", method: "transferencia" });
  const payment = await run(db, "applyAdvance", { advanceId: advance.id, chargeId, amount: 100 });
  assert.equal(db.row("clientAdvances", advance.id).remaining, 475);
  assert.equal(db.row("monthlyCharges", chargeId).balanceRemaining, 50);
  const before = JSON.stringify([...db.rows]);
  db.failCommit = true;
  await assert.rejects(run(db, "reverseApplication", { chargeId, paymentId: payment.id }), /Injected/);
  assert.equal(JSON.stringify([...db.rows]), before);
  db.failCommit = false;
  await run(db, "reverseApplication", { chargeId, paymentId: payment.id });
  assert.equal(db.row("monthlyCharges", chargeId).paidAmount, 0);
  assert.equal(db.row("monthlyCharges", chargeId).balanceRemaining, 150);
  assert.equal(db.row("monthlyCharges", chargeId).status, "pendiente");
  assert.equal(db.row("clients", "a").currentBalance, 150);
  assert.equal(db.row("clientAdvances", advance.id).remaining, 575);
  assert.equal(db.row("clientAdvances", advance.id).status, "vigente");
  assert.equal(db.row("paymentApplications", payment.id).status, "reversed");
  await run(db, "reverseApplication", { chargeId, paymentId: payment.id });
  assert.equal(db.row("clientAdvances", advance.id).remaining, 575);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1575);
  assert.equal(db.list("financialMovements").length, 1);
});

test("refunding unused advance preserves its already applied payment and can be retried safely", async () => {
  const db = new Database(initial()), invoice = await run(db, "issueSale", sale());
  const advance = await run(db, "advance", { clientId: "a", amount: 575, bankAccountId: "bank", method: "transferencia" });
  await run(db, "applyAdvance", { advanceId: advance.id, chargeId: `chg-inv-${invoice.id}`, amount: 100 });
  const operation = randomUUID();
  await run(db, "cancelAdvance", { id: advance.id }, operation);
  await run(db, "cancelAdvance", { id: advance.id }, operation);
  assert.equal(db.row("clientAdvances", advance.id).refundedAmount, 475);
  assert.equal(db.row("clientAdvances", advance.id).remaining, 0);
  assert.equal(db.row("monthlyCharges", `chg-inv-${invoice.id}`).paidAmount, 100);
  assert.equal(db.row("clients", "a").currentBalance, 15);
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1100);
});

test("reports remove a cancelled paid sale from collections, retain its credit, and reflect the subsequent refund", async () => {
  const db = new Database(initial());
  const first = await run(db, "issueSale", sale("a", { items: [{ productId: "srv", name: "Servicio QA", quantity: 1, unitPrice: 500, ivaRate: 15 }] }));
  await run(db, "payCharge", { chargeId: `chg-inv-${first.id}`, amount: 575, bankAccountId: "bank" });
  const second = await run(db, "issueSale", sale("a", { items: [{ productId: "srv", name: "Servicio QA", quantity: 1, unitPrice: 150, ivaRate: 0 }] }));
  await run(db, "payCharge", { chargeId: `chg-inv-${second.id}`, amount: 100, bankAccountId: "bank" });
  assert.equal(summarizeReceivables(db.list("monthlyCharges")).totalRecaudado, 675);
  await run(db, "cancelSale", { id: first.id });
  const report = summarizeReceivables(db.list("monthlyCharges"));
  assert.equal(report.totalRecaudado, 100); assert.equal(report.totalFacturado, 150);
  assert.equal(report.totalPendiente, 50); assert.equal(report.pendientesCount, 1);
  assert.equal(report.pagadosCount, 0); assert.equal(report.anuladosCount, 1);
  assert.deepEqual(activeReceivables(db.list("monthlyCharges")).map(charge => charge.invoiceId), [second.id]);
  assert.equal(summarizeCash(db.list("financialMovements")).saldoNeto, 675);
  const credit = db.list("clientAdvances")[0];
  assert.equal(credit.remaining, 575);
  await run(db, "cancelAdvance", { id: credit.id });
  assert.equal(db.row("clientAdvances", credit.id).status, "anulado");
  assert.deepEqual(summarizeCash(db.list("financialMovements")), { totalIngresos: 675, totalEgresos: 575, devoluciones: 575, saldoNeto: 100 });
  assert.deepEqual(summarizeOperatingExpenses(db.list("expenses")), { total: 0, byCategory: {} });
  assert.equal(summarizeReceivables(db.list("monthlyCharges")).totalRecaudado, 100);
  assert.equal(db.row("monthlyCharges", `chg-inv-${second.id}`).paidAmount, 100);
  await run(db, "expense", { supplierName: "Proveedor QA", expenseDate: "2026-11-06", description: "Mantenimiento",
    category: "mantenimiento", amount: 20.25, bankAccountId: "bank", paymentMethod: "transferencia" });
  assert.deepEqual(summarizeOperatingExpenses(db.list("expenses")), { total: 20.25, byCategory: { mantenimiento: 20.25 } });
  assert.equal(summarizeCash(db.list("financialMovements")).totalEgresos, 595.25);
});
test("R17: transfer commits both legs, and an injected commit failure commits neither",async()=>{
  const db=new Database(initial());db.failCommit=true;await assert.rejects(run(db,"transfer",{fromId:"bank",toId:"bank2",amount:100}),/Injected/);
  assert.equal(db.row("bankAccounts","bank").currentBalance,1000);assert.equal(db.list("financialMovements").length,0);
  db.failCommit=false;await run(db,"transfer",{fromId:"bank",toId:"bank2",amount:100});assert.equal(db.row("bankAccounts","bank").currentBalance,900);assert.equal(db.row("bankAccounts","bank2").currentBalance,100);
});
test("R07/R08: pre/post periods, long frequencies, zero tariffs and duplicate billing",async()=>{
  const service={id:"svc",clientId:"a",planId:"srv",inventoryProductId:"srv",planName:"QA",status:"activo",contractStartDate:"2026-01-01",billingFrequency:"mensual",customPrice:100,ivaRate:15,billingType:"prepago",cycleAnchor:"calendario"};
  const pre=planServicePeriod(service,10,2026,"2026-10-27"),post=planServicePeriod({...service,billingType:"postpago"},10,2026,"2026-10-27");
  assert.equal(pre.eligible,true);assert.equal(post.eligible,false);assert.equal(planServicePeriod({...service,billingFrequency:"anual"},10,2026,"2026-10-27").eligible,false);
  const db=new Database({...initial(),clientServices:[service]});await run(db,"recur",{clientId:"a",serviceIds:["svc"],month:10,year:2026,expectedTotal:115});
  await assert.rejects(run(db,"recur",{clientId:"a",serviceIds:["svc"],month:10,year:2026,expectedTotal:115}),/ya fue emitido/);
  assert.equal(db.list("clientServices").length,1);assert.equal(db.list("monthlyCharges").length,1);
});
test("R18/R19: purchase, partial supplier payment, and stock valuation reconcile",async()=>{
  const db=new Database({...initial(),inventoryProducts:[{id:"p",name:"Router",sku:"P",type:"producto",stock:10,stockByWarehouse:{wh:10},baseCost:50,tracksStock:true,status:"activo"}],inventoryWarehouses:[{id:"wh",name:"QA"}]});
  const invoice=await run(db,"purchase",{supplierId:"supplier",documentNumber:"QA-1",date:"2026-10-01",paymentCondition:"credito",paidAmount:100,bankAccountId:"bank",items:[{productId:"p",name:"Router",warehouseId:"wh",quantity:5,unitCost:40,ivaRate:15,discount:0}]});
  assert.equal(invoice.total,230);assert.equal(invoice.balanceRemaining,130);assert.equal(db.row("bankAccounts","bank").currentBalance,900);assert.equal(db.row("inventoryProducts","p").stock,15);assert.ok(Math.abs(db.row("inventoryProducts","p").baseCost-46.6666667)<0.00001);
});
test("R26: missing legacy data is proposed for import, conflicting existing data is never overwritten",()=>{
  const snapshot={inventoryCategories:[{id:"cat",name:"Servicios"}],clients:[{id:"a",identificationType:"PASAPORTE",identificationNumber:"QA-00001",businessName:"PRUEBA CLIENTE",email:"qa@example.test",phone:"0990000000",address:"QA",status:"activo"}]};
  const plan=planSnapshotRecovery(snapshot,{clients:[{...snapshot.clients[0],businessName:"Nombre persistido"}]});
  assert.equal(plan.find(p=>p.id==="cat")?.state,"missing");assert.equal(plan.find(p=>p.id==="a")?.state,"conflict");
});
test("R05: one calculation preserves zero and supports mixed configured tax rates",()=>{
  const sum=calculateLines([{quantity:1,unitPrice:50,ivaRate:15},{quantity:2,unitPrice:10,ivaRate:0},{quantity:1,unitPrice:0,ivaRate:0}]);
  assert.equal(sum.total,77.5);assert.equal(sum.ivaTotal,7.5);assert.equal(sum.items[2].unitPrice,0);
});

const servicePayload=(extra={})=>({clientId:"a",inventoryProductId:"srv",planId:"srv",planName:"Servicio QA",
  customPrice:100,ivaRate:15,billingType:"prepago",billingFrequency:"mensual",cycleAnchor:"calendario",
  contractStartDate:"2026-11-01",billingDay:1,advanceNoticeDay:26,status:"activo",...extra});

const runSchedule = (db: Database, date: string) => runScheduledRecurringBilling(db as unknown as Firestore, date);

test("El calendario solo emite los servicios del día contratado y recupera una fecha de otro mes", async () => {
  const db = new Database(initial());
  await run(db, "assignService", servicePayload({ contractStartDate: "2026-12-01" }));
  await run(db, "assignService", servicePayload({ contractStartDate: "2026-12-03", cycleAnchor: "aniversario", billingDay: 3 }));
  assert.equal((await runSchedule(db, "2026-12-01")).issued, 1);
  assert.equal((await runSchedule(db, "2026-12-02")).issued, 0);
  assert.equal((await runScheduledRecurringBilling(db as unknown as Firestore, "2027-01-01", "2026-12-03")).issued, 1);
  assert.deepEqual(db.list("billingInvoices").map(note => [note.date, note.items.length]), [["2026-12-01", 1], ["2026-12-03", 1]]);
});

test("La corrida del día 2 emite una nota y una cuenta por cobrar por cada servicio del cliente", async () => {
  const db = new Database(initial());
  const services = [];
  for (const billingType of ["prepago", "prepago", "pospago", "pospago"]) {
    services.push(await run(db, "assignService", servicePayload({ billingDay: 2, contractStartDate: "2026-11-01", billingType })));
  }
  assert.equal((await runSchedule(db, "2026-12-01")).issued, 0);
  assert.equal((await runSchedule(db, "2026-12-02")).issued, 4);
  assert.equal((await runSchedule(db, "2026-12-02")).issued, 0);
  const notes = db.list("billingInvoices");
  assert.equal(new Set(notes.map(note => note.documentNumber)).size, 4);
  assert.equal(db.list("monthlyCharges").length, 4);
  assert.equal(db.row("clients", "a").currentBalance, 460);
  for (const [index, note] of notes.entries()) {
    assert.equal(note.date, "2026-12-02");
    assert.equal(note.items.length, 1);
    assert.equal(note.items[0].serviceId, services[index].id);
    assert.equal(note.items[0].periodStart, index < 2 ? "2026-12-01" : "2026-11-01");
  }
});

test("Una nota de octubre emitida en noviembre solo coincide con su período administrativo", async () => {
  const db = new Database(initial());
  const service = await run(db, "assignService", servicePayload({ billingType: "pospago" }));
  const old = await run(db, "issueSale", sale("a", { date: "2026-11-26", notes: "Período administrativo: 10/2026" }));
  const preview = () => previewScheduledRecurringBilling(db as unknown as Firestore, "2026-12-01");
  assert.equal((await preview()).rows.find(row => row.serviceId === service.id)?.status, "ready");
  assert.equal((await runSchedule(db, "2026-12-01")).issued, 1);
  assert.equal(db.list("billingInvoices").length, 2);
  assert.equal(db.row("billingInvoices", old.id).notes, "Período administrativo: 10/2026");
});

test("La exclusión se limita al período y desactivar el automático permite emitir manualmente", async () => {
  const db = new Database(initial());
  const svc = await run(db, "assignService", servicePayload({ automaticBillingEnabled: false }));
  assert.equal(scheduledServicePeriods(svc, "2026-12-01").length, 0);
  await run(db, "setServiceBillingExclusion", { id: svc.id, period: "2026-11", excluded: true });
  const excluded = db.row("clientServices", svc.id);
  assert.equal(planServicePeriod(excluded, 11, 2026, "2026-11-01").eligible, false);
  assert.equal(planServicePeriod(excluded, 12, 2026, "2026-12-01").eligible, true);
  assert.equal(excluded.status, "activo");
  assert.equal(db.list("billingInvoices").length, 0);
});

test("La vista previa detecta una nota previa y la conciliación vincula el período sin duplicar cartera", async () => {
  const db = new Database(initial());
  const svc = await run(db, "assignService", servicePayload({ cycleAnchor: "aniversario", contractStartDate: "2026-11-05", billingDay: 5 }));
  const note = await run(db, "issueSale", sale("a", { date: "2026-11-05" }));
  const storedNote = structuredClone(db.row("billingInvoices", note.id));
  const preview = () => previewScheduledRecurringBilling(db as unknown as Firestore, "2026-11-05");
  const row = (await preview()).rows.find(row => row.serviceId === svc.id);
  assert.equal(row?.status, "review");
  assert.equal(row?.candidateInvoiceId, note.id);
  assert.equal((await runSchedule(db, "2026-11-05")).issued, 0);
  assert.equal(db.list("billingInvoices").length, 1);
  assert.equal(db.row("recurringScheduleRuns", "2026-11-05").reviewCount, 1);
  await run(db, "reconcileRecurringPeriod", { serviceId: svc.id, periodStart: "2026-11-05", invoiceId: note.id });
  assert.equal((await preview()).rows.find(row => row.serviceId === svc.id)?.status, "issued");
  assert.equal(db.list("billingInvoices").length, 1);
  assert.equal(db.list("monthlyCharges").length, 1);
  assert.deepEqual(db.row("billingInvoices", note.id), storedNote);
  await run(db, "cancelSale", { id: note.id });
  assert.equal((await preview()).rows.find(row => row.serviceId === svc.id)?.status, "cancelled");
  assert.equal((await runSchedule(db, "2026-11-05")).issued, 0);
});

test("Un reintento conserva la fecha contractual de emisión y acumula una sola nota", async () => {
  const db = new Database(initial());
  await run(db, "assignService", servicePayload({ contractStartDate: "2026-12-01" }));
  const cl = db as unknown as Firestore;
  assert.equal((await runScheduledRecurringBilling(cl, "2026-12-02", "2026-12-01")).issued, 1);
  assert.equal((await runScheduledRecurringBilling(cl, "2026-12-03", "2026-12-01")).issued, 0);
  assert.equal(db.list("billingInvoices")[0].date, "2026-12-01");
  assert.equal(db.row("recurringScheduleRuns", "2026-12-01").issued, 1);
});

test("La ventana agotada deja clientes pendientes y el reintento concurrente emite una sola nota", async () => {
  const db = new Database(initial());
  await run(db, "assignService", servicePayload({ autoRenew: false, contractStartDate: "2026-12-01" }));
  const firestore = db as unknown as Firestore;
  assert.equal((await runScheduledRecurringBilling(firestore, "2026-12-01", "2026-12-01", 0)).pendingCount, 1);
  assert.equal(db.row("recurringScheduleRuns", "2026-12-01").status, "partial");
  assert.equal(db.list("billingInvoices").length, 0);
  const results = await Promise.all([
    runScheduledRecurringBilling(firestore, "2026-12-02", "2026-12-01"),
    runScheduledRecurringBilling(firestore, "2026-12-02", "2026-12-01"),
  ]);
  assert.equal(results.reduce((sum, result) => sum + result.issued, 0), 1);
  assert.equal(db.list("monthlyCharges").length, 1);
  assert.equal(db.row("recurringScheduleRuns", "2026-12-01").status, "completed");
});

test("El inicio de período es independiente del contrato y la modalidad cambia la exigibilidad", () => {
  const service = { id: "separate-dates", ...servicePayload({ contractStartDate: "2026-11-01", billingPeriodStartDate: "2026-12-07", cycleAnchor: "aniversario" }) };
  const prepaid = initialServicePeriod(service);
  assert.ok(prepaid.eligible);
  assert.equal(prepaid.billingStart, "2026-12-07");
  assert.equal(prepaid.periodEnd, "2027-01-07");
  assert.equal(prepaid.issueDate, "2026-12-07");
  assert.equal(prepaid.line.description, "Período del 07/12/2026 al 06/01/2027 (PREPAGO)");
  const postpaid = initialServicePeriod({ ...service, billingType: "pospago" });
  assert.ok(postpaid.eligible);
  assert.equal(postpaid.periodEnd, prepaid.periodEnd);
  assert.equal(postpaid.issueDate, "2027-01-07");
  assert.equal(planServicePeriod(service, 12, 2026, "2026-12-06").eligible, false);
  assert.equal(planServicePeriod(service, 12, 2026, "2026-12-07").eligible, true);
  for (const [frequency, end] of [["trimestral", "2027-03-07"], ["semestral", "2027-06-07"], ["anual", "2027-12-07"]]) {
    const period = initialServicePeriod({ ...service, billingFrequency: frequency });
    assert.ok(period.eligible);
    assert.equal(period.periodEnd, end);
  }
  const calendar = initialServicePeriod({ ...service, cycleAnchor: "calendario", firstPeriodPolicy: "prorrateo" });
  assert.ok(calendar.eligible);
  assert.equal(calendar.billingStart, "2026-12-07");
  assert.equal(calendar.periodEnd, "2027-01-01");
  assert.equal(calendar.line.unitPrice, 80.65);
  assert.equal(initialServicePeriod({ ...service, billingPeriodStartDate: "2026-10-31" }).eligible, false);
  assert.equal(initialServicePeriod({ ...service, contractEndDate: "2026-12-31" }).eligible, false);
  assert.equal(initialServicePeriod({ ...service, billingPeriodStartDate: "2026-02-30" }).eligible, false);
});

test("La fecha elegida persiste y la corrida emite el mismo período de la vista previa", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-07T17:00:00Z") });
  const db = new Database(initial());
  const assigned = await run(db, "assignService", servicePayload({ billingPeriodStartDate: "2026-12-07", cycleAnchor: "aniversario", billingDay: 7 }));
  assert.equal(assigned.contractStartDate, "2026-11-01");
  assert.equal(assigned.billingPeriodStartDate, "2026-12-07");
  assert.equal(assigned.nextRenewalDate, "2027-01-07");
  assert.equal(db.list("billingInvoices").length, 0);
  assert.equal((await runSchedule(db, "2026-12-01")).issued, 0);
  const preview = previewScheduledService(assigned, "2026-11-07");
  assert.equal(preview.emissionDate, "2026-12-07");
  assert.equal((await runSchedule(db, "2026-12-07")).issued, 1);
  const invoice = db.list("billingInvoices")[0];
  assert.equal(invoice.items[0].description, preview.plans?.[0].line.description);
  assert.equal(invoice.items[0].periodStart, "2026-12-07");
  assert.equal(invoice.total, 115);
  assert.equal((await runSchedule(db, "2026-12-07")).issued, 0);
  await assert.rejects(run(db, "editService", { id: assigned.id, billingPeriodStartDate: "2026-12-20" }), /se cruza/);
  await run(db, "editService", { id: assigned.id, billingPeriodStartDate: "2027-01-07" });
  assert.equal(db.row("clientServices", assigned.id).billingPeriodStartDate, "2027-01-07");
  await assert.rejects(run(db, "assignService", servicePayload({ billingPeriodStartDate: "2026-10-31" })), /vigencia/);
  await assert.rejects(run(db, "assignService", servicePayload({ billingPeriodStartDate: "" })));
});

test("Los servicios anteriores conservan su origen de facturación al editar el contrato", async () => {
  const old = { id: "legacy-origin", ...servicePayload({ installationDate: "2026-11-01" }) };
  assert.equal(serviceBillingStart(old), "2026-11-01");
  assert.deepEqual(initialServicePeriod(old), initialServicePeriod({ ...old, billingPeriodStartDate: "2026-11-01" }));
  const db = new Database({ ...initial(), clientServices: [old] });
  await run(db, "editService", { id: old.id, contractStartDate: "2026-10-01", planName: "Nombre actualizado" });
  assert.equal(db.row("clientServices", old.id).billingPeriodStartDate, "2026-11-01");
  await run(db, "editService", { id: old.id, nextRenewalDate: "2027-02-01" });
  assert.equal(db.row("clientServices", old.id).nextRenewalDate, "2027-02-01");
  assert.equal(db.row("clientServices", old.id).billingPeriodStartDate, "2026-11-01");
});

test("El alta del cliente y del servicio no genera nota, cartera ni reserva de secuencial", async () => {
  const db = new Database(initial());
  const client = await run(db, "createClient", {
    client: { businessName: "CLIENTE QA NUEVO", identificationType: "PASAPORTE", identificationNumber: "NEW-QA-01",
      email: "qa@example.test", phone: "0990000000", address: "Quito", status: "activo" },
    service: servicePayload({ emitFirstInvoice: true }),
  });
  const assigned = db.list("clientServices").find(row => row.clientId === client.id);
  assert.equal(client.totalActiveServices, 1);
  assert.equal(client.currentBalance, 0);
  assert.equal(assigned.saleStatus, "pendiente_venta");
  assert.equal(assigned.emitFirstInvoice, undefined);
  await run(db, "editService", { id: assigned.id, customPrice: 120 });
  for (const collection of ["billingInvoices", "monthlyCharges", "billingPeriods", "sequences", "documentNumbers"]) {
    assert.equal(db.list(collection).length, 0, collection);
  }
});

test("La corrida del día 1 distingue prepago, pospago, servicios excluidos y reintentos", async () => {
  const db = new Database(initial());
  const prepaid = await run(db, "assignService", servicePayload({ paymentMethod: "efectivo" }));
  const postpaid = await run(db, "assignService", servicePayload({ clientId: "b", billingType: "pospago" }));
  await run(db, "assignService", servicePayload({ isBillableInCurrentCycle: false }));
  assert.equal((await runSchedule(db, "2026-11-05")).issued, 0);
  const results = await Promise.all([runSchedule(db, "2026-11-01"), runSchedule(db, "2026-11-01")]);
  assert.equal(results.reduce((sum, result) => sum + result.issued, 0), 1);
  assert.deepEqual(results.flatMap(result => result.failures), []);
  const first = db.list("billingInvoices")[0];
  assert.equal(first.date, "2026-11-01");
  assert.equal(first.total, 115);
  assert.equal(first.items[0].serviceId, prepaid.id);
  const charge = db.row("monthlyCharges", `chg-inv-${first.id}`);
  assert.equal(charge.expectedPaymentMethod, "efectivo");
  assert.equal(charge.paidAmount, 0);
  assert.equal(charge.balanceRemaining, 115);
  assert.equal(db.list("financialMovements").length, 0);
  assert.equal(db.row("clients", "a").currentBalance, 115);
  assert.equal(db.row("clientServices", prepaid.id).nextRenewalDate, "2026-12-01");
  assert.equal((await runSchedule(db, "2026-12-01")).issued, 2);
  const postpaidNote = db.list("billingInvoices").find(invoice => invoice.clientId === "b");
  assert.equal(postpaidNote.date, "2026-12-01");
  assert.equal(postpaidNote.items[0].serviceId, postpaid.id);
  assert.equal(postpaidNote.items[0].periodStart, "2026-11-01");
});

test("Los ciclos aniversario se programan para el día de emisión del período y conservan el período anual pospago", () => {
  const service = { id: "anniversary", ...servicePayload({ contractStartDate: "2026-11-05", cycleAnchor: "aniversario", billingDay: 5 }) };
  assert.deepEqual(scheduledServicePeriods(service, "2026-11-01"), []);
  assert.deepEqual(scheduledServicePeriods(service, "2026-11-05").map(plan => plan.periodStart), ["2026-11-05"]);
  const annual = { ...service, billingType: "pospago", billingFrequency: "anual" };
  assert.deepEqual(scheduledServicePeriods(annual, "2027-11-01"), []);
  assert.deepEqual(scheduledServicePeriods(annual, "2027-11-05").map(plan => plan.periodStart), ["2026-11-05"]);
  const newAfterRun = { ...service, contractStartDate: "2026-11-01", billingDay: 1, createdAt: "2026-11-01T15:00:00Z" };
  assert.deepEqual(scheduledServicePeriods(newAfterRun, "2026-12-01").map(plan => plan.periodStart), ["2026-12-01"]);
});

test("La vista previa comparte fechas, descripción y cálculo con la emisión programada", () => {
  const service = { id: "qa", ...servicePayload({ contractStartDate: "2026-11-05", cycleAnchor: "aniversario", billingDay: 5, creditDays: 27, createdAt: "2026-11-05T18:00:00Z" }) };
  const prepaid = previewScheduledService(service, "2026-11-06");
  assert.equal(prepaid.emissionDate, "2026-12-05");
  assert.equal(prepaid.dueDate, "2027-01-01");
  assert.equal(prepaid.plans?.[0].line.description, "Período del 05/12/2026 al 04/01/2027 (PREPAGO)");
  assert.deepEqual(prepaid.plans, scheduledServicePeriods(service, "2026-12-05"));

  const postpaid = previewScheduledService({ ...service, billingType: "pospago" }, "2026-11-06");
  assert.equal(postpaid.emissionDate, "2026-12-05");
  assert.equal(postpaid.plans?.[0].line.description, "Período del 05/11/2026 al 04/12/2026 (POSPAGO)");

  const calendar = previewScheduledService({ ...service, cycleAnchor: "calendario", firstPeriodPolicy: "prorrateo" }, "2026-11-05");
  assert.equal(calendar.plans?.[0].line.description, "Período del 05/11/2026 al 30/11/2026 (PREPAGO)");
  assert.equal(calendar.plans?.[0].line.unitPrice, 86.67);
  assert.equal(previewScheduledService({ ...service, contractEndDate: "2026-11-09" }, "2026-11-06").reason, "El ciclo excede el contrato; requiere ajuste o renovación.");
});

test("Editar un servicio conserva su nombre elegido y permite quitar la vigencia al pasar a indefinido", async () => {
  const db = new Database(initial());
  const service = await run(db, "assignService", servicePayload({ planName: "Servicio acordado", contractEndDate: "2027-10-31" }));
  assert.equal(db.row("clientServices", service.id).planName, "Servicio acordado");
  await run(db, "editService", { id: service.id, planName: "Servicio actualizado", contractDuration: "indefinido", contractEndDate: "", paymentMethod: "transferencia" });
  const edited = db.row("clientServices", service.id);
  assert.equal(edited.planName, "Servicio actualizado");
  assert.equal(edited.contractEndDate, undefined);
  assert.equal(edited.paymentMethod, "transferencia");

  // Incluso si se pasa contractDuration="indefinido" sin enviar contractEndDate vacío, el servidor limpia la fecha límite heredada
  const dated = await run(db, "assignService", servicePayload({ planName: "Con plazo", contractDuration: "anual", contractEndDate: "2026-11-30" }));
  await run(db, "editService", { id: dated.id, contractDuration: "indefinido" });
  assert.equal(db.row("clientServices", dated.id).contractEndDate, undefined);
});

test("Anular cancela el cobro y permite reemitir manualmente con otro número, una sola vez", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-01T16:00:00Z") });
  const db = new Database(initial());
  const service = await run(db, "assignService", servicePayload());
  await runSchedule(db, "2026-11-01");
  const first = db.list("billingInvoices")[0];
  await run(db, "cancelSale", { id: first.id });
  assert.equal(db.row("billingInvoices", first.id).status, "anulada");
  assert.equal(db.row("monthlyCharges", `chg-inv-${first.id}`).status, "anulado");
  assert.equal(db.row("monthlyCharges", `chg-inv-${first.id}`).balanceRemaining, 0);
  assert.equal(db.row("clients", "a").currentBalance, 0);
  assert.equal(db.row("clientServices", service.id).lastBilledPeriod, undefined);
  assert.equal(db.list("billingPeriods")[0].status, "cancelled");
  assert.equal((await runSchedule(db, "2026-11-01")).issued, 0);
  const selection = { clientId: "a", month: 11, year: 2026, serviceIds: [service.id], expectedTotal: 115 };
  const replacement = await run(db, "recur", selection);
  assert.equal(replacement.documentNumber, "010-001-000000002");
  assert.equal(db.row("clients", "a").currentBalance, 115);
  assert.equal(db.list("billingPeriods")[0].invoiceId, replacement.id);
  assert.deepEqual(db.list("billingPeriods")[0].previousInvoiceIds, [first.id]);
  await assert.rejects(run(db, "recur", selection), /ya fue emitido/);
});

test("Un período histórico se puede recuperar aunque la anulación antigua dejara sus marcas de emisión", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-06T16:00:00Z") });
  const db = new Database(initial());
  const service = await run(db, "assignService", servicePayload());
  const selection = { clientId: "a", month: 11, year: 2026, serviceIds: [service.id], expectedTotal: 115 };
  const first = await run(db, "recur", selection);
  db.rows.set("billingInvoices/" + first.id, { ...first, status: "anulada" });
  db.rows.delete("billingPeriods/" + db.list("billingPeriods")[0].id);
  const replacement = await run(db, "recur", selection);
  assert.equal(db.row("clientServices", service.id).saleInvoiceId, replacement.id);
  assert.deepEqual(db.list("billingPeriods")[0].previousInvoiceIds, [first.id]);
});

test("R29: mostrador y recurrencia comparten serie salvo si se configura un punto de servicios", async () => {
  const shared = new Database(initial());
  const counter = await run(shared, "issueSale", sale());
  await run(shared, "assignService", servicePayload());
  await runSchedule(shared, "2026-11-01");
  const recurring = shared.list("billingInvoices").find(invoice => invoice.saleChannel === "servicio");
  assert.equal(counter.documentNumber, "010-001-000000001");
  assert.equal(recurring.documentNumber, "010-001-000000002");

  const separate = new Database({ ...initial(), sriCompanyConfig: [{ id: "cfg", establecimiento: "001", puntoEmision: "001", puntoEmisionServicios: "002" }] });
  await run(separate, "issueSale", sale());
  await run(separate, "assignService", servicePayload());
  await runSchedule(separate, "2026-11-01");
  assert.deepEqual(separate.list("billingInvoices").map(invoice => invoice.documentNumber), ["001-001-000000001", "001-002-000000001"]);
});
test("R29: the series honours the establishment chosen at the point of sale",async()=>{
  const db=new Database(initial());
  const custom=await run(db,"issueSale",sale("a",{establishment:"007"}));
  assert.equal(custom.documentNumber,"007-001-000000001");
  assert.equal(db.row("sequences","nota_venta_007-001").value,1);
});


test("Plantillas compartidas permiten reemplazar el archivo, conservar identidad y rechazar ediciones concurrentes", async () => {
  const db = new Database(initial());
  const input = { name: "Contrato QA", description: "Modelo", category: "Contratos", systemTemplateId: "sys-contract",
    fileName: "anterior.docx", fileSize: "2 KB", fileType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    fileData: "/api/blob/download?provider=gcs&pathname=templates%2Fanterior.docx", uploadedAt: "2026-11-09", uploadedBy: "QA" };
  const created = await save(user, "documentTemplates", input, "sys-contract", 0, db as unknown as Firestore);
  assert.equal(created.version, 1);
  const edited = await save(user, "documentTemplates", { fileName: "correcto.docx", fileData: "/api/blob/download?provider=gcs&pathname=templates%2Fcorrecto.docx" }, "sys-contract", 1, db as unknown as Firestore);
  assert.equal(edited.id, created.id); assert.equal(edited.version, 2);
  assert.equal(db.row("documentTemplates", "sys-contract").fileName, "correcto.docx");
  assert.equal(db.list("documentTemplates").length, 1);
  await assert.rejects(save(user, "documentTemplates", { name: "Edición antigua" }, "sys-contract", 1, db as unknown as Firestore), { status: 409 });
  assert.equal(db.row("documentTemplates", "sys-contract").name, "Contrato QA");
  assert.equal(db.list("operationLog").length, 2);
  await remove(user, "documentTemplates", "sys-contract", 2, db as unknown as Firestore);
  assert.equal(db.list("documentTemplates").length, 0);
  assert.equal(db.list("operationLog").length, 3);
});

test("La administración de plantillas se delega explícitamente y se bloquea sin permiso", async () => {
  const db = new Database(initial());
  const template = { name: "Plantilla QA", description: "Prueba", category: "Técnico / Red", fileName: "archivo.xlsx", fileSize: "2 KB", fileType: "application/octet-stream",
    fileData: "/api/blob/download?provider=gcs&pathname=templates%2Farchivo.xlsx", uploadedAt: "2026-11-09", uploadedBy: "QA" };
  const technician: UserProfile = { ...user, role: "tecnico", permissions: ["manage_network"], modulePermissions: { plantillas: { enabled: true, actions: { canManageTemplates: false } } } };
  await assert.rejects(save(technician, "documentTemplates", template, "template", 0, db as unknown as Firestore), { status: 403 });
  const delegated = { ...technician, modulePermissions: { plantillas: { enabled: true, actions: { canManageTemplates: true } } } };
  await save(delegated, "documentTemplates", template, "template", 0, db as unknown as Firestore);
  assert.equal(db.list("documentTemplates").length, 1);
  await assert.rejects(remove(technician, "documentTemplates", "template", 1, db as unknown as Firestore), { status: 403 });
  assert.equal(schemas.documentTemplates.safeParse({ ...template, fileData: "#" }).success, false);
  assert.equal(schemas.documentTemplates.safeParse({ ...template, fileData: "javascript:alert(1)" }).success, false);
});

test("Retención recibida de cliente (SRI Ecuador) salda la CxC sin sumar dinero a bancos y se revierte sin generar anticipo", async () => {
  const { receivedPayments } = await import("../payment-report.ts");
  const base = initial();
  const db = new Database({
    ...base,
    monthlyCharges: [
      {
        id: "chg-ret-1",
        clientId: "a",
        clientName: "Cliente A",
        clientRuc: "1790012345001",
        invoiceNumber: "001-010-000000777",
        month: 12,
        year: 2026,
        serviceDescription: "Soporte Técnico",
        subtotal: 100,
        ivaAmount: 15,
        total: 115,
        paidAmount: 0,
        balanceRemaining: 115,
        status: "pendiente",
        payments: [],
      },
    ],
  });

  // 1. Transferencia bancaria por el valor neto ($101.75)
  await run(db, "payCharge", {
    chargeId: "chg-ret-1",
    amount: 101.75,
    method: "Transferencia Bancaria",
    bankAccountId: "bank",
    date: "2026-12-20",
    reference: "TRF-99881",
  });
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1101.75);
  assert.equal(db.row("monthlyCharges", "chg-ret-1").balanceRemaining, 13.25);
  assert.equal(db.row("monthlyCharges", "chg-ret-1").status, "parcial");

  // 2. Validaciones: sin comprobante o suma IR+IVA inconsistente debe rechazarse
  await assert.rejects(
    run(db, "payCharge", {
      chargeId: "chg-ret-1",
      entryType: "withholding",
      amount: 13.25,
      date: "2026-12-20",
      reference: "",
    }),
    { status: 400 }
  );
  await assert.rejects(
    run(db, "payCharge", {
      chargeId: "chg-ret-1",
      entryType: "withholding",
      amount: 13.25,
      withholdingIrAmount: 2.0,
      withholdingIvaAmount: 5.0,
      date: "2026-12-20",
      reference: "001-002-000045678",
    }),
    { status: 400 }
  );

  // 3. Registro válido de Retención SRI ($2.75 IR + $10.50 IVA = $13.25)
  const withholdingPayment = await run(db, "payCharge", {
    chargeId: "chg-ret-1",
    entryType: "withholding",
    amount: 13.25,
    withholdingIrAmount: 2.75,
    withholdingIvaAmount: 10.5,
    date: "2026-12-20",
    reference: "001-002-000045678",
  });

  // Saldo de deuda queda en $0.00 (pagado), pero banco NO sube y no crea movimiento de caja
  assert.equal(db.row("monthlyCharges", "chg-ret-1").balanceRemaining, 0);
  assert.equal(db.row("monthlyCharges", "chg-ret-1").status, "pagado");
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1101.75);
  assert.equal(db.list("financialMovements").length, 1);

  // Reporte de pagos recibidos clasifica claramente la retención como Retención SRI sin banco
  const reportRows = receivedPayments({
    financialMovements: db.list("financialMovements"),
    monthlyCharges: db.list("monthlyCharges"),
    clientAdvances: db.list("clientAdvances"),
    bankAccounts: db.list("bankAccounts"),
  });
  const retRow = reportRows.find((r) => r.kind === "Retención SRI");
  assert.ok(retRow);
  assert.equal(retRow.amount, 13.25);
  assert.equal(retRow.status, "Retención SRI");
  assert.equal(retRow.withholdingIrAmount, 2.75);
  assert.equal(retRow.withholdingIvaAmount, 10.5);

  // 4. Revertir retención reabre la deuda de $13.25 sin tocar banco ni crear anticipo en efectivo
  await run(db, "reverseApplication", { chargeId: "chg-ret-1", paymentId: withholdingPayment.id });
  assert.equal(db.row("monthlyCharges", "chg-ret-1").balanceRemaining, 13.25);
  assert.equal(db.row("monthlyCharges", "chg-ret-1").status, "parcial");
  assert.equal(db.row("bankAccounts", "bank").currentBalance, 1101.75);
  assert.equal(db.list("clientAdvances").length, 0);
});
