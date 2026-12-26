import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { UserProfile } from "@/types";
import {
  concessionDocId,
  emptyConcession,
  extractClientConcessions,
  isArcotelConcessionDocId,
  normalizeConcession,
} from "./arcotel-concession.ts";
import { remove, save, snapshot } from "./server/operations.ts";
import { requireDocumentAccess } from "./server/document-access.ts";
import { userFixture } from "./server/test-support/user-store.ts";
import { completePermissions, setPermission } from "./permission-catalog.ts";
import { supplierCategoriesWithDefaults } from "./supplier-categories.ts";
import { getEcuadorDate } from "./date-utils.ts";

function addCalendarDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  return dt.toISOString().slice(0, 10);
}

test("new concessions and missing server records are blank", () => {
  assert.deepEqual(normalizeConcession(undefined), emptyConcession());
  assert.deepEqual(normalizeConcession(null), emptyConcession());
  assert.equal(emptyConcession().reminderDays, 0);
});

test("exact cached demo concession is omitted without changing the source or real custom fields", () => {
  const demo = { titleName: "Permiso Único para Prestación de Servicios del Régimen General de Telecomunicaciones",
    titleDate: "2020-08-15", concessionaireCode: "CON-SVA-2024-089", lastPolicyDate: "2026-06-15",
    websiteUrl: "https://www.inntelcorp.com", reminderDays: 30,
    additionalFields: [{ id: "f-1", label: "Número de Trámite Quipux", value: "ARCOTEL-CZT4-2026-0422-M" },
      { id: "real", label: "Expediente propio", value: "2026-01" }] };
  const source = structuredClone(demo);
  assert.deepEqual(normalizeConcession(demo), { ...emptyConcession(), additionalFields: [demo.additionalFields[1]] });
  assert.deepEqual(demo, source);
  const real = { ...demo, concessionaireCode: "CONCESION-REAL-18" };
  assert.deepEqual(normalizeConcession(real), real);
});

test("extractClientConcessions isolates each client and never leaks global arcotelConcession", () => {
  const rows = [
    { id: "arcotelConcession", titleName: "GLOBAL CONTAMINADO", concessionaireCode: "1222784", lastPolicyDate: "2031-07-07", reminderDays: 30 },
    { id: concessionDocId("cli-a"), titleName: "RESOLUCIÓN CLIENTE A", concessionaireCode: "COD-A", lastPolicyDate: "2026-08-01", reminderDays: 30 },
    { id: concessionDocId("cli-b"), titleName: "RESOLUCIÓN CLIENTE B", concessionaireCode: "COD-B", lastPolicyDate: "2027-01-15", reminderDays: 45 },
  ];

  const byClient = extractClientConcessions(rows);
  assert.equal(Object.keys(byClient).length, 2);
  assert.equal(byClient["cli-a"].titleName, "RESOLUCIÓN CLIENTE A");
  assert.equal(byClient["cli-a"].clientId, "cli-a");
  assert.equal(byClient["cli-b"].titleName, "RESOLUCIÓN CLIENTE B");
  assert.equal(byClient["cli-b"].clientId, "cli-b");
  assert.equal(byClient["cli-c"], undefined);

  assert.equal(isArcotelConcessionDocId("arcotelConcession"), true);
  assert.equal(isArcotelConcessionDocId("arcotelConcession_cli-a"), true);
  assert.equal(isArcotelConcessionDocId("arcotelConcession_"), false);
  assert.equal(isArcotelConcessionDocId("otherConfig"), false);
});

test("save allows an ARCOTEL role user to persist per-client concession without overwriting other clients", async () => {
  let matrix = completePermissions();
  matrix = setPermission(matrix, "arcotel.enabled", true);
  matrix = setPermission(matrix, "arcotel.actions.canManageRegulatoryData", true);
  const arcotelUser: UserProfile = {
    uid: "u-arcotel",
    email: "azucena@inntelcorp.test",
    displayName: "Azucena",
    role: "admin",
    status: "activo",
    accessRoleId: "role-admin-custom",
    permissionModelVersion: 2,
    modulePermissions: matrix,
  };

  const fixture = userFixture();
  fixture.rows.set("clients/cli-1", { id: "cli-1", businessName: "Cliente A", status: "activo" });
  fixture.rows.set("clients/cli-2", { id: "cli-2", businessName: "Cliente B", status: "activo" });
  await save(
    arcotelUser,
    "systemConfig",
    { clientId: "cli-1", titleName: "RESOLUCIÓN A", concessionaireCode: "111", lastPolicyDate: "2026-07-07", reminderDays: 30 },
    concessionDocId("cli-1"),
    undefined,
    fixture.services.db
  );
  await save(
    arcotelUser,
    "systemConfig",
    { clientId: "cli-2", titleName: "RESOLUCIÓN B", concessionaireCode: "222", lastPolicyDate: "2027-03-10", reminderDays: 45 },
    concessionDocId("cli-2"),
    undefined,
    fixture.services.db
  );

  assert.equal(fixture.rows.get("systemConfig/arcotelConcession_cli-1")?.titleName, "RESOLUCIÓN A");
  assert.equal(fixture.rows.get("systemConfig/arcotelConcession_cli-2")?.titleName, "RESOLUCIÓN B");
  assert.equal(fixture.rows.has("systemConfig/arcotelConcession"), false);
});

test("policies persist per-client with attachment metadata and allow policy upload for canManageRegulatoryData role", async () => {
  let matrix = completePermissions();
  matrix = setPermission(matrix, "arcotel.enabled", true);
  matrix = setPermission(matrix, "arcotel.actions.canManageRegulatoryData", true);
  matrix = setPermission(matrix, "arcotel.actions.canManageRegulatoryFiles", false);
  const policyAdmin: UserProfile = {
    uid: "u-policy-admin",
    email: "azucena@inntelcorp.test",
    displayName: "Azucena",
    role: "admin",
    status: "activo",
    accessRoleId: "role-admin-policy",
    permissionModelVersion: 2,
    modulePermissions: matrix,
  };

  // Uploading and reading a policy attachment under arcotel/<clientId>/polizas/ must be authorized
  assert.doesNotThrow(() => requireDocumentAccess(policyAdmin, "arcotel/cli-1/polizas/poliza.pdf", "write"));
  assert.doesNotThrow(() => requireDocumentAccess(policyAdmin, "arcotel/cli-1/polizas/poliza.pdf", "read"));
  // Non-policy regulatory uploads still enforce canManageRegulatoryFiles
  assert.throws(() => requireDocumentAccess(policyAdmin, "arcotel/cli-1/sietel_tarifas/reporte.xlsx", "write"));

  const fixture = userFixture();
  fixture.rows.set("clients/cli-1", { id: "cli-1", businessName: "CEDEÑO CASTRO", status: "activo" });
  fixture.rows.set("clients/cli-2", { id: "cli-2", businessName: "VERA BURGOS", status: "activo" });

  await save(
    policyAdmin,
    "policies",
    {
      clientId: "cli-1",
      policyNumber: "POL-2026-20992",
      insuranceCompany: "BANECUADOR",
      policyType: "fiel_cumplimiento",
      titleGrantCode: "1222784",
      startDate: "2026-12-14",
      expirationDate: "2031-07-07",
      insuredAmount: 482,
      status: "vigente",
      daysUntilExpiration: 1665,
      pdfUrl: "/api/blob/download?provider=gcs&pathname=arcotel%2Fcli-1%2Fpolizas%2Fpoliza.pdf",
      fileName: "poliza-cedeno.pdf",
      fileSize: "120.0 KB",
      byteSize: 122880,
      sha256: "abc123",
    },
    "pol-uuid-1",
    undefined,
    fixture.services.db
  );

  const saved = fixture.rows.get("policies/pol-uuid-1");
  assert.equal(saved?.clientId, "cli-1");
  assert.equal(saved?.fileName, "poliza-cedeno.pdf");
  assert.equal(saved?.pdfUrl, "/api/blob/download?provider=gcs&pathname=arcotel%2Fcli-1%2Fpolizas%2Fpoliza.pdf");
  const allPolicies = [...fixture.rows.entries()]
    .filter(([key]) => key.startsWith("policies/"))
    .map(([, value]) => value);
  assert.equal(allPolicies.filter((p) => p.clientId === "cli-1").length, 1);
  assert.equal(allPolicies.filter((p) => p.clientId === "cli-2").length, 0);
});

function snapshotDb(rows: Record<string, any[]>) {
  return {
    collection(name: string) {
      const makeQuery = (fields?: string[], filters: Array<[string, unknown]> = []): any => ({
        where: (field: string, _op: string, value: unknown) => makeQuery(fields, [...filters, [field, value]]),
        select: (...keys: string[]) => makeQuery(keys, filters),
        orderBy: () => makeQuery(fields, filters),
        limit: () => makeQuery(fields, filters),
        doc: (id: string) => ({
          get: async () => {
            const match = (rows[name] || []).find((r) => r.id === id);
            return { exists: Boolean(match), id, data: () => (match ? structuredClone(match) : undefined) };
          },
        }),
        get: async () => {
          const matched = (rows[name] || []).filter((row) =>
            filters.every(([f, v]) => row[f] === v)
          );
          const docs = matched.map((row) => ({
            id: row.id,
            data: () =>
              fields
                ? Object.fromEntries(fields.filter((key) => key in row).map((key) => [key, row[key]]))
                : structuredClone(row),
          }));
          return { docs, size: docs.length, empty: !docs.length };
        },
      });
      return makeQuery();
    },
  } as any;
}

test("policy reminderDays drives por_vencer status in snapshot and Concesión no longer adds +12 months to expiration", async () => {
  const arcotelSource = fs.readFileSync(
    new URL("../components/modules/arcotel/ArcotelManager.tsx", import.meta.url),
    "utf8"
  );
  assert.equal(
    arcotelSource.includes("addMonthsSafely(activeConcession.lastPolicyDate, 12)"),
    false,
    "ArcotelManager must not invent +12 months onto lastPolicyDate"
  );

  const superadmin: UserProfile = {
    uid: "u-super",
    email: "super@inntelcorp.test",
    displayName: "Superadmin",
    role: "superadmin",
    status: "activo",
    permissions: ["all"],
  };
  const fixture = userFixture();
  fixture.rows.set("clients/cli-1", { id: "cli-1", businessName: "Cliente Test", status: "activo" });
  const in45Days = addCalendarDays(getEcuadorDate(), 45);
  await save(
    superadmin,
    "policies",
    {
      clientId: "cli-1",
      policyNumber: "POL-REM-60",
      insuranceCompany: "Chubb",
      policyType: "fiel_cumplimiento",
      titleGrantCode: "1222784",
      startDate: getEcuadorDate(),
      expirationDate: in45Days,
      reminderDays: 60,
      insuredAmount: 1000,
      status: "vigente",
      daysUntilExpiration: 45,
    },
    "pol-rem-60",
    undefined,
    fixture.services.db
  );

  const savedPolicy = fixture.rows.get("policies/pol-rem-60");
  assert.equal(savedPolicy?.reminderDays, 60);

  const snap = await snapshot(superadmin, snapshotDb({ policies: [{ ...savedPolicy, id: "pol-rem-60" }] }));
  const loadedPolicy = (snap.policies as any[]).find((p) => p.id === "pol-rem-60");
  assert.equal(loadedPolicy?.reminderDays, 60);
  assert.equal(loadedPolicy?.status, "por_vencer");
});

test("supplierCategories can be created, renamed, deactivated and block duplicates", async () => {
  const superadmin: UserProfile = {
    uid: "u-super",
    email: "super@inntelcorp.test",
    displayName: "Superadmin",
    role: "superadmin",
    status: "activo",
    permissions: ["all"],
  };
  const fixture = userFixture();

  await save(superadmin, "supplierCategories", { name: "Consultoría Legal", active: true }, "cat-legal", undefined, fixture.services.db);
  await assert.rejects(
    () => save(superadmin, "supplierCategories", { name: "consultoria legal", active: true }, "cat-legal-dup", undefined, fixture.services.db),
    { status: 409 }
  );
  await save(superadmin, "supplierCategories", { name: "Consultoría Regulatoria", active: false }, "cat-legal", undefined, fixture.services.db);
  await assert.rejects(
    () => remove(superadmin, "supplierCategories", "cat-legal", undefined, fixture.services.db),
    { status: 400 }
  );

  const savedRows = [...fixture.rows.entries()]
    .filter(([k]) => k.startsWith("supplierCategories/"))
    .map(([, v]) => v as any);
  const merged = supplierCategoriesWithDefaults(savedRows);
  assert.equal(merged.find((c) => c.id === "cat-legal")?.name, "Consultoría Regulatoria");
  assert.equal(merged.find((c) => c.id === "cat-legal")?.active, false);
});

test("staffDirectory populates Responsable options for non-admin trámites users without exposing systemUsers", async () => {
  let matrix = completePermissions();
  matrix = setPermission(matrix, "arcotel.enabled", true);
  matrix = setPermission(matrix, "arcotel.actions.canManageRegulatoryData", true);
  matrix = setPermission(matrix, "personas.enabled", false);

  const adminUser: UserProfile = {
    uid: "u-azucena",
    email: "azucena@inntelcorp.test",
    displayName: "AZUCENA RODRIGUEZ",
    role: "admin",
    status: "activo",
    accessRoleId: "role-administrativo",
    accessRoleName: "ADMINISTRATIVO",
    permissionModelVersion: 2,
    modulePermissions: matrix,
  };

  const db = snapshotDb({
    users: [
      { id: "u-azucena", displayName: "AZUCENA RODRIGUEZ", role: "admin", status: "activo", email: "azucena@inntelcorp.test" },
      { id: "u-carlos", displayName: "CARLOS TECNICO", role: "tecnico", status: "activo", email: "carlos@inntelcorp.test" },
      { id: "u-inactivo", displayName: "EX EMPLEADO", role: "tecnico", status: "inactivo", email: "ex@inntelcorp.test" },
    ],
  });

  const snap = await snapshot(adminUser, db);
  assert.deepEqual(snap.systemUsers, [], "systemUsers must remain restricted");
  const staff = snap.staffDirectory as Array<{ uid: string; displayName: string; role: string }>;
  assert.ok(staff.some((m) => m.displayName === "AZUCENA RODRIGUEZ"));
  assert.ok(staff.some((m) => m.displayName === "CARLOS TECNICO"));
  assert.equal(staff.some((m) => m.displayName === "EX EMPLEADO"), false);
  assert.equal("email" in staff[0], false, "staffDirectory must not expose email or sensitive fields");
});
