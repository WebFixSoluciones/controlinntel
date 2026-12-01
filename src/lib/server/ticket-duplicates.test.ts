import assert from "node:assert/strict";
import test from "node:test";
import type { Firestore } from "firebase-admin/firestore";
import type { UserProfile } from "@/types";
import { Database } from "./testing/commercial-database.ts";

const user: UserProfile = { uid: "qa", email: "qa@example.test", displayName: "QA", role: "superadmin", status: "activo", permissions: ["all"] };
const report = { clientId: "client-qa", serviceId: "service-qa", title: "Revisión del enlace", description: "Revisar pérdida de señal.", status: "abierto", version: 1 };
const original = { ...report, id: "original", ticketNumber: "TK-004", createdAt: "2026-12-01T17:00:00.000Z" };
const copy = { ...report, id: "copy", ticketNumber: "TK-005", createdAt: "2026-12-01T17:00:01.000Z" };

test("Cerrar un duplicado conserva ambos tickets y no agrega una respuesta al cliente", async () => {
  const db = new Database({ tickets: [original, copy] });
  const { closeDuplicateTicket } = await import("./ticket-duplicates.ts");
  const close = () => closeDuplicateTicket(user, copy.id, original.id, db as unknown as Firestore);
  const result = await close();
  assert.deepEqual(await close(), result);
  assert.deepEqual(db.row("tickets", original.id), original);
  assert.equal(result.status, "cerrado");
  assert.equal(result.duplicateOfTicketNumber, "TK-004");
  assert.equal(result.ticketNumber, "TK-005");
  assert.equal(result.messages, undefined);
  assert.equal(db.list("operationLog").length, 1);
});

test("Cerrar como duplicado protege los tickets con actividad o con otra incidencia", async () => {
  const { closeDuplicateTicket } = await import("./ticket-duplicates.ts");
  for (const candidate of [{ ...copy, messages: [{ body: "Asistencia registrada" }] }, { ...copy, description: "Otra incidencia." }]) {
    const db = new Database({ tickets: [original, candidate] });
    await assert.rejects(closeDuplicateTicket(user, candidate.id, original.id, db as unknown as Firestore), { status: 409 });
    assert.deepEqual(db.row("tickets", candidate.id), candidate);
  }
});
