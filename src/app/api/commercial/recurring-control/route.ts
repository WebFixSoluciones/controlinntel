import { NextRequest, NextResponse } from "next/server";
import { cents, money, validDate } from "@/lib/commercial-core";
import { getEcuadorDate } from "@/lib/date-utils";
import { canAccessSubmodule, canUser, canViewFinancialAmounts, canViewServicePrices } from "@/lib/permissions";
import { adminServices } from "@/lib/server/admin";
import { previewScheduledRecurringBilling } from "@/lib/server/commercial";
import { actor, HttpError, requirePermission } from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  try {
    const user = await actor(request);
    requirePermission(user, "manage_finance");
    if (!canAccessSubmodule(user, "ventas", "recurrentes")) throw new HttpError(403, "No tienes acceso a Ventas recurrentes.");
    const { db } = adminServices();
    const date = request.nextUrl.searchParams.get("date") || getEcuadorDate();
    if (!validDate(date)) throw new HttpError(400, "Selecciona una fecha válida.");
    const canSeeAmounts = canViewFinancialAmounts(user) && canViewServicePrices(user);
    const [preview, log, operations] = await Promise.all([
      previewScheduledRecurringBilling(db, date),
      db.collection("recurringScheduleRuns").orderBy("date", "desc").limit(12).get(),
      db.collection("operationLog").where("source.result.scheduledDate", "==", date).get(),
    ]);
    // El registro atómico conserva los documentos emitidos aunque cambie el contrato.
    const invoiceIds = new Set<string>();
    for (const operation of operations.docs) {
      const entry = operation.data();
      if (entry.type !== "scheduledRecurringBilling") continue;
      for (const effect of entry.effects ?? []) {
        if (effect.collection === "billingInvoices" && effect.after?.documentType === "nota_venta") {
          invoiceIds.add(effect.id);
        }
      }
    }
    const snapshots = invoiceIds.size
      ? await db.getAll(...[...invoiceIds].map(id => db.collection("billingInvoices").doc(id)))
      : [];
    const invoices = snapshots.flatMap(snapshot => {
      const invoice = snapshot.data();
      return invoice && invoice.status !== "anulada" && invoice.status !== "borrador" ? [invoice] : [];
    });
    const issued = invoices.map(invoice => ({
      client: String(invoice.clientName || ""),
      document: String(invoice.documentNumber || ""),
      service: (invoice.items ?? []).map((item: { name: string; description?: string }) =>
        [item.name, item.description].filter(Boolean).join(" — ")).join("\n"),
      total: canSeeAmounts ? invoice.total as number : null,
    })).sort((a, b) => a.document.localeCompare(b.document));
    const report = {
      notes: issued,
      clientCount: new Set(invoices.map(invoice => invoice.clientId)).size,
      total: canSeeAmounts ? money(issued.reduce((sum, note) => sum + cents(note.total), 0)) : null,
    };
    const runs = log.docs.map(doc => {
      const { date, issued, reviewCount, failures, status, completedAt, pendingCount } = doc.data();
      return { date, issued, reviewCount, failures: failures || [], status, completedAt, pendingCount: pendingCount || 0 };
    });
    const canLink = canUser(user, "ventas", "canCreateInvoice");
    const rows = preview.rows.map(row => ({ ...row, total: canSeeAmounts ? row.total : null,
      candidateInvoiceId: canLink ? row.candidateInvoiceId : undefined }));
    return NextResponse.json({ date, rows, runs, report, configuration: {
      schedulerConfigured: Boolean(process.env.CRON_SECRET), renewalEmailEnabled: process.env.RENEWAL_EMAIL_ENABLED === "true",
    } }, { headers });
  } catch (error) {
    if (!(error instanceof HttpError)) console.error("[recurring-control] No se pudo consultar la vista previa.", error);
    return NextResponse.json({ error: error instanceof HttpError ? error.message : "No se pudo consultar la vista previa de recurrencia." },
      { status: error instanceof HttpError ? error.status : 503, headers });
  }
}
