import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { addDays } from "@/lib/commercial-core";
import { getEcuadorDate } from "@/lib/date-utils";
import { adminServices } from "@/lib/server/admin";
import { runScheduledRecurringBilling } from "@/lib/server/commercial";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Tarea recurrente sin configurar." }, { status: 503 });
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(request.headers.get("authorization") || "");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return NextResponse.json({ error: "Acceso restringido." }, { status: 401 });
  }
  const today = getEcuadorDate();
  try {
    const { db } = adminServices();
    const deadline = Date.now() + 45_000;
    const current = await runScheduledRecurringBilling(db, today, today, deadline);
    const checkpoint = db.collection("recurringScheduleState").doc("daily");
    // Primer día autorizado para el nuevo calendario. Los períodos anteriores
    // ya fueron administrados mediante los lotes mensuales.
    const nextDate: string = (await checkpoint.get()).get("nextDate") ?? "2026-12-01";
    let recovery;
    if (nextDate < today && Date.now() < deadline) {
      recovery = await runScheduledRecurringBilling(db, today, nextDate, deadline);
      const run = db.collection("recurringScheduleRuns").doc(nextDate);
      await db.runTransaction(async tx => {
        const state = (await tx.get(run)).data();
        const cursor = (await tx.get(checkpoint)).data();
        if ((cursor?.nextDate ?? "2026-12-01") === nextDate && state?.completedAt &&
          state.status !== "running" && !state.failures?.length && !state.pendingCount) {
          tx.set(checkpoint, { nextDate: addDays(nextDate, 1) });
        }
      });
    }
    return NextResponse.json({ ...current, recovery }, { status: current.failures.length || recovery?.failures.length ? 500 : 200 });
  } catch (error) {
    console.error("[recurring-schedule] Falló la ejecución:", error);
    return NextResponse.json({ error: "No se pudo procesar la facturación programada." }, { status: 503 });
  }
}
