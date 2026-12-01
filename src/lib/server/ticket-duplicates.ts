import type { DocumentData, Firestore } from "firebase-admin/firestore";
import type { UserProfile } from "@/types";
import { canAccessModule, canRoleAction } from "../permissions.ts";
import { isEarlierDuplicateCandidate } from "../ticket-status.ts";
import { adminServices } from "./admin.ts";
import { recordOperation } from "./operation-log.ts";
import { HttpError, requirePermission } from "./security.ts";

export async function closeDuplicateTicket(user: UserProfile, id: string, originalId: string, db: Firestore = adminServices().db): Promise<DocumentData> {
  requirePermission(user, "manage_tickets");
  if (!canAccessModule(user, "tickets") || !canRoleAction(user, "tickets", "canEditTicket") || !canRoleAction(user, "tickets", "canResolveTickets")) {
    throw new HttpError(403, "No tienes permiso para cerrar tickets duplicados.");
  }
  if (id === originalId) throw new HttpError(400, "Selecciona el ticket original.");
  return db.runTransaction(async tx => {
    const ref = db.collection("tickets").doc(id);
    const [duplicateSnapshot, originalSnapshot] = await tx.getAll(ref, db.collection("tickets").doc(originalId));
    const duplicateData = duplicateSnapshot.data(), originalData = originalSnapshot.data();
    if (!duplicateData || !originalData) throw new HttpError(404, "El ticket o su original ya no existe.");
    const duplicate = { ...duplicateData, id }, original = { ...originalData, id: originalId };
    if (duplicateData.status === "cerrado" && duplicateData.duplicateOfTicketId === originalId) return duplicate;
    if (duplicateData.status !== "abierto" || duplicateData.messages?.length || !isEarlierDuplicateCandidate(duplicate, original)) {
      throw new HttpError(409, "Los tickets dejaron de coincidir o el duplicado ya tiene actividad. Actualiza el detalle.");
    }
    const timestamp = new Date().toISOString();
    const after = { ...duplicate, status: "cerrado", duplicateOfTicketId: originalId, duplicateOfTicketNumber: originalData.ticketNumber,
      resolvedAt: timestamp, updatedAt: timestamp, version: Number(duplicateData.version || 0) + 1 };
    tx.set(ref, after);
    recordOperation(tx, db, user, "CLOSE_DUPLICATE_TICKET", [{ collection: "tickets", id, beforeVersion: duplicateData.version ?? null, after }]);
    return after;
  });
}
