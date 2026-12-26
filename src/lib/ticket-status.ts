import type { Ticket } from "@/types";

export function isClosedTicketStatus(status: unknown): boolean {
  return status === "resuelto" || status === "cerrado";
}

export function isEarlierDuplicateCandidate(ticket: Partial<Ticket>, original: Partial<Ticket>) {
  const originalTime = Date.parse(original.createdAt || "");
  return Boolean(ticket.clientId) && original.id !== ticket.id && Boolean(original.ticketNumber)
    && originalTime < Date.parse(ticket.createdAt || "")
    && (["clientId", "department", "serviceId", "nodeName", "title", "description"] as const).every(field =>
      String(original[field] ?? "").trim() === String(ticket[field] ?? "").trim());
}

export function requiresPublicTicketReply(current: unknown, next: unknown, reply?: { body: string; isInternal: boolean }): boolean {
  return current !== next && isClosedTicketStatus(next) && (!reply || reply.isInternal || !reply.body.trim());
}
