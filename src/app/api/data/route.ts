import { NextRequest, NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { actor, HttpError } from "@/lib/server/security";
import { snapshot,save,remove,reveal,revealNodePassword } from "@/lib/server/operations";
import { collectionPermissions, type Entity } from "@/lib/permissions";
import { VaultConfigurationError } from "@/lib/server/vault-key";
import { validationIssues } from "@/lib/validation-issues";
import { closeDuplicateTicket } from "@/lib/server/ticket-duplicates";
export const runtime="nodejs";
export const dynamic="force-dynamic";

// Rate limiting en memoria para protección de funciones serverless en Vercel
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(key: string, limit = 120, windowMs = 60000): boolean {
  const now = Date.now();
  const entry = rateLimitMap.get(key);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count++;
  return true;
}

const id=z.string().regex(/^[a-zA-Z0-9_-]{1,150}$/);
const command=z.object({
  action:z.enum(["save","delete","reveal","createTicket","closeDuplicateTicket"]),
  service:z.record(z.unknown()).optional(),
  entity:z.enum(Object.keys(collectionPermissions) as [Entity,...Entity[]]).optional(),
  id:id.optional(),version:z.number().int().positive().optional(),data:z.record(z.unknown()).optional(),
  serviceId: id.optional(),
  operationId: z.string().uuid().optional(),
  originalId: id.optional(),
  month:z.number().optional(),year:z.number().optional(),method:z.string().max(200).optional(),
});
function failure(error:unknown) {
  const status=error instanceof HttpError?error.status:error instanceof ZodError?400:503;
  if (error instanceof VaultConfigurationError) console.error("Vault unavailable", { code: error.code });
  return NextResponse.json({error:error instanceof HttpError || error instanceof VaultConfigurationError?error.message:error instanceof ZodError?"Revisa los campos indicados antes de guardar.":"Servicio temporalmente no disponible. Comprueba la configuración del servidor.",...(error instanceof ZodError ? { fieldErrors: validationIssues(error.issues) } : {})},{status,headers:{"Cache-Control":"no-store"}});
}
export async function GET(request:NextRequest) {
  try {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    if (!checkRateLimit(`data-get-${ip}`, 120)) {
      return NextResponse.json({ error: "Demasiadas solicitudes. Espera un momento." }, { status: 429, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json(await snapshot(await actor(request)),{headers:{"Cache-Control":"no-store"}});
  }
  catch(error) {return failure(error);}
}
export async function POST(request:NextRequest) {
  try {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    if (!checkRateLimit(`data-post-${ip}`, 120)) {
      return NextResponse.json({ error: "Demasiadas solicitudes. Espera un momento." }, { status: 429, headers: { "Cache-Control": "no-store" } });
    }
    if(Number(request.headers.get("content-length")||0)>262144) throw new HttpError(413,"Solicitud demasiado grande.");
    const user=await actor(request),body=command.parse(await request.json());
    let result:unknown;
    switch(body.action) {
      case "createTicket":
        if (!body.operationId || !body.data) throw new HttpError(400, "Faltan los datos para crear el ticket.");
        result = await save(user, "tickets", { ...body.data, status: "abierto" }, `tck-${body.operationId}`, undefined, undefined, body.operationId);
        break;
      case "closeDuplicateTicket":
        if (!body.id || !body.originalId) throw new HttpError(400, "Indica los dos tickets.");
        await closeDuplicateTicket(user, body.id, body.originalId);
        break;
      case "save":
        if(!body.entity||!body.data) throw new HttpError(400,"Datos incompletos.");
        result=await save(user,body.entity,body.data,body.id,body.version);break;
      case "delete":
        if(!body.entity||!body.id) throw new HttpError(400,"Datos incompletos.");
        await remove(user,body.entity,body.id,body.version);break;
      case "reveal":
        if(!body.entity||!body.id) throw new HttpError(400,"Datos incompletos.");
        if (body.entity === "nodes") {
          if (!body.serviceId) throw new HttpError(400, "Selecciona el sistema del nodo.");
          result = await revealNodePassword(user, body.id, body.serviceId);
        } else result=await reveal(user,body.entity,body.id);
        break;
    }
    return NextResponse.json({result},{headers:{"Cache-Control":"no-store"}});
  } catch(error) {return failure(error);}
}
