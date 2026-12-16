import test from "node:test";
import assert from "node:assert/strict";
import type { UserProfile } from "@/types";
import {
  concessionDocId,
  emptyConcession,
  extractClientConcessions,
  isArcotelConcessionDocId,
  normalizeConcession,
} from "./arcotel-concession.ts";
import { save } from "./server/operations.ts";
import { requireDocumentAccess } from "./server/document-access.ts";
import { userFixture } from "./server/test-support/user-store.ts";
import { completePermissions, setPermission } from "./permission-catalog.ts";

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
