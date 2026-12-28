import test from "node:test";
import assert from "node:assert/strict";
import {
  formatShortMonthYearEs,
  getServiceRenewalStatus,
  nextRenewalAfterPeriod,
  planManualServicePeriod,
  resolveInitialRenewalDate,
} from "./commercial-core.ts";
import type { UserProfile } from "@/types";
import { badgeTone } from "./badge-tone.ts";
import { executeCommercial, runScheduledRecurringBilling } from "./server/commercial.ts";
import { Database } from "./server/testing/commercial-database.ts";

const superadmin: UserProfile = {
  uid: "admin-1",
  email: "admin@inntel.test",
  displayName: "Admin",
  role: "superadmin",
  status: "activo",
  permissions: ["manage_clients", "manage_finance", "manage_network"],
};

function baseState() {
  return {
    clients: [
      { id: "cli-1", businessName: "ISP Alpha", identificationType: "RUC", identificationNumber: "1790011223001", status: "activo" },
    ],
    inventoryProducts: [
      { id: "srv-1", sku: "SRV-1", name: "ARCOTEL", type: "servicio", status: "activo", salePrice: 100, ivaRate: 15, baseCost: 0, tracksStock: false, stock: 0, stockByWarehouse: {} },
    ],
    sriCompanyConfig: [
      { id: "cfg", establecimiento: "001", puntoEmision: "010", secuencialNotaVenta: 1 },
    ],
  };
}

test("REC-01: emitir servicio POSTPAGO avanza nextRenewalDate al siguiente ciclo en lugar de dejarlo vencido", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T15:00:00Z") });
  const service = {
    id: "svc-post",
    clientId: "cli-1",
    inventoryProductId: "srv-1",
    planId: "srv-1",
    planName: "ARCOTEL",
    status: "activo",
    contractStartDate: "2026-11-01",
    billingPeriodStartDate: "2026-11-01",
    cycleAnchor: "calendario",
    billingFrequency: "mensual",
    billingType: "pospago",
    customPrice: 100,
    ivaRate: 15,
    nextRenewalDate: "2026-12-01",
  };
  const db = new Database({ ...baseState(), clientServices: [service] });
  await executeCommercial(superadmin, {
    action: "recur",
    operationId: "op-rec-01",
    data: { clientId: "cli-1", serviceIds: ["svc-post"], month: 11, year: 2026, expectedTotal: 115 },
  }, db as any);

  const updated = db.row("clientServices", "svc-post");
  assert.equal(updated.lastBilledPeriod, "2026-11");
  assert.equal(updated.nextRenewalDate, "2027-01-01");
  assert.equal(nextRenewalAfterPeriod(service, "2026-12-01"), "2027-01-01");
  assert.equal(getServiceRenewalStatus(updated, "2026-12-14").tone, "emerald");
});

test("REC-02: servicio con autoRenew=true extiende contractEndDate automáticamente al emitir", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T15:00:00Z") });
  const service = {
    id: "svc-auto",
    clientId: "cli-1",
    inventoryProductId: "srv-1",
    planId: "srv-1",
    planName: "ARCOTEL",
    status: "activo",
    contractStartDate: "2025-12-01",
    contractEndDate: "2026-11-30",
    contractDuration: "anual",
    autoRenew: true,
    billingPeriodStartDate: "2025-12-01",
    cycleAnchor: "calendario",
    billingFrequency: "mensual",
    billingType: "prepago",
    customPrice: 100,
    ivaRate: 15,
  };
  const plan = planManualServicePeriod(service, 12, 2026);
  assert.equal(plan.eligible, true);
  if (plan.eligible) {
    assert.equal(plan.autoRenewedContractEndDate, "2027-11-30");
  }

  const db = new Database({ ...baseState(), clientServices: [service] });
  await executeCommercial(superadmin, {
    action: "recur",
    operationId: "op-rec-02",
    data: { clientId: "cli-1", serviceIds: ["svc-auto"], month: 12, year: 2026, expectedTotal: 115 },
  }, db as any);

  assert.equal(db.row("clientServices", "svc-auto").contractEndDate, "2027-11-30");
});

test("REC-03: servicio legado sin ivaRate y con producto de catálogo archivado sigue siendo facturable y editable", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T15:00:00Z") });
  const state = baseState();
  state.inventoryProducts[0].status = "inactivo";
  const service = {
    id: "svc-legacy",
    clientId: "cli-1",
    inventoryProductId: "srv-1",
    planId: "srv-1",
    planName: "ARCOTEL",
    status: "activo",
    contractStartDate: "2026-12-01",
    billingPeriodStartDate: "2026-12-01",
    cycleAnchor: "calendario",
    billingFrequency: "mensual",
    billingType: "prepago",
    customPrice: 100,
    billingDay: 1,
  };
  const db = new Database({ ...state, clientServices: [service] });

  const schedule = await runScheduledRecurringBilling(db as any, "2026-12-01", "2026-12-01");
  assert.equal(schedule.issued, 1);
  assert.equal(db.row("clientServices", "svc-legacy").nextRenewalDate, "2027-01-01");

  await executeCommercial(superadmin, {
    action: "editService",
    operationId: "op-rec-03-edit",
    data: { id: "svc-legacy", notes: "Renovación verificada" },
  }, db as any);
  assert.equal(db.row("clientServices", "svc-legacy").notes, "Renovación verificada");
});

test("REC-04: anular la nota revierte nextRenewalDate y resolveInitialRenewalDate evita nacer vencido en contratos históricos", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T15:00:00Z") });
  const service = {
    id: "svc-cancel",
    clientId: "cli-1",
    inventoryProductId: "srv-1",
    planId: "srv-1",
    planName: "ARCOTEL",
    status: "activo",
    contractStartDate: "2026-11-01",
    billingPeriodStartDate: "2026-11-01",
    cycleAnchor: "calendario",
    billingFrequency: "mensual",
    billingType: "pospago",
    customPrice: 100,
    ivaRate: 15,
    nextRenewalDate: "2026-12-01",
  };
  const db = new Database({ ...baseState(), clientServices: [service] });
  const invoice = await executeCommercial(superadmin, {
    action: "recur",
    operationId: "op-rec-04-emit",
    data: { clientId: "cli-1", serviceIds: ["svc-cancel"], month: 11, year: 2026, expectedTotal: 115 },
  }, db as any);
  assert.equal(db.row("clientServices", "svc-cancel").nextRenewalDate, "2027-01-01");

  await executeCommercial(superadmin, {
    action: "cancelSale",
    operationId: "op-rec-04-cancel",
    data: { id: invoice.id, reason: "Anulación de prueba" },
  }, db as any);
  assert.equal(db.row("clientServices", "svc-cancel").nextRenewalDate, "2026-12-01");

  assert.equal(
    resolveInitialRenewalDate({ billingFrequency: "mensual" }, "2025-02-01", "2026-12-14"),
    "2027-01-01"
  );
});

test("REC-05: getServiceRenewalStatus calibra alertas mensuales (<=5d) vs anuales (<=15d/<=30d) y muestra próximo período sin alarmar", () => {
  const monthlyOk = getServiceRenewalStatus(
    { billingFrequency: "mensual", nextRenewalDate: "2027-01-01", status: "activo" },
    "2026-12-14"
  );
  assert.equal(monthlyOk.tone, "emerald");
  assert.equal(monthlyOk.isExpiringSoon, false);
  assert.equal(monthlyOk.label, "Al día (faltan 18d)");
  assert.equal(badgeTone(monthlyOk.label), "positive");
  assert.equal(formatShortMonthYearEs("2026-11"), "Nov 2026");

  const monthlySoon = getServiceRenewalStatus(
    { billingFrequency: "mensual", nextRenewalDate: "2026-12-19", status: "activo" },
    "2026-12-14"
  );
  assert.equal(monthlySoon.tone, "amber");
  assert.equal(monthlySoon.isExpiringSoon, true);
  assert.equal(badgeTone(monthlySoon.label), "warning");

  const annualWarn = getServiceRenewalStatus(
    { billingFrequency: "anual", nextRenewalDate: "2026-12-28", status: "activo" },
    "2026-12-14"
  );
  assert.equal(annualWarn.tone, "amber");
  assert.equal(annualWarn.isExpiringSoon, true);
  assert.ok(!annualWarn.label.toLowerCase().includes("caduc"));
});

test("REC-06: servicios con contrato indefinido nunca muestran caducidad ni vencimiento, solo estado de ciclo", () => {
  // Incluso con una fecha contractEndDate heredada o próxima renovación en 4 días, un servicio indefinido no caduca
  const indefiniteUpcoming = getServiceRenewalStatus(
    {
      billingFrequency: "mensual",
      contractDuration: "indefinido",
      contractEndDate: "2026-12-01",
      nextRenewalDate: "2027-01-01",
      status: "activo",
    },
    "2026-12-28"
  );
  assert.equal(indefiniteUpcoming.isIndefinite, true);
  assert.equal(indefiniteUpcoming.isExpiringSoon, false);
  assert.equal(indefiniteUpcoming.isContractExpired, undefined);
  assert.equal(indefiniteUpcoming.tone, "emerald");
  assert.equal(indefiniteUpcoming.label, "Sin caducidad (4d)");
  assert.equal(badgeTone(indefiniteUpcoming.label), "positive");

  // Servicio indefinido anual a 10 días del próximo ciclo tampoco muestra "A punto de caducar"
  const indefiniteAnnual = getServiceRenewalStatus(
    {
      billingFrequency: "anual",
      contractDuration: "indefinido",
      nextRenewalDate: "2027-01-07",
      status: "activo",
    },
    "2026-12-28"
  );
  assert.equal(indefiniteAnnual.isExpiringSoon, false);
  assert.equal(indefiniteAnnual.tone, "emerald");
  assert.equal(indefiniteAnnual.label, "Sin caducidad (10d)");

  // Si la fecha del próximo ciclo ya pasó, informa "Ciclo pendiente" (amber), nunca "Vencido" ni "Caducado"
  const indefinitePastCycle = getServiceRenewalStatus(
    {
      billingFrequency: "mensual",
      contractDuration: "indefinido",
      nextRenewalDate: "2026-12-25",
      status: "activo",
    },
    "2026-12-28"
  );
  assert.equal(indefinitePastCycle.isIndefinite, true);
  assert.equal(indefinitePastCycle.isExpiringSoon, false);
  assert.equal(indefinitePastCycle.tone, "amber");
  assert.equal(indefinitePastCycle.label, "Ciclo pendiente (3d)");
  assert.equal(badgeTone(indefinitePastCycle.label), "warning");
});
