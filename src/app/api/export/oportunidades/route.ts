import type { NextRequest } from "next/server";
import { getActor } from "@/lib/session";
import { canViewDashboard } from "@/lib/authz";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { dayKey } from "@/lib/time";
import { csvCell as cell } from "@/lib/csv";
import { OPP_EXPORT_HEAD, opportunityExport } from "@/server/opportunity-export";
import { renderOpportunityPdf } from "@/server/opportunity-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Lista do Andamento com os filtros da tela: ?formato=csv (Excel) ou pdf. Somente gestão. */
export async function GET(req: NextRequest) {
  const actor = await getActor();
  if (!actor || actor.mustChangePassword) return new Response("Não autenticado", { status: 401 });
  if (!canViewDashboard(actor)) return new Response("Sem permissão", { status: 403 });
  const sp = req.nextUrl.searchParams;
  const pdf = sp.get("formato") === "pdf";
  const x = await opportunityExport(actor, sp);
  await db.$transaction((tx) => audit(tx, { actorId: actor.id, action: pdf ? "export.opportunities_pdf" : "export.opportunities_csv", entityType: "Opportunity", entityId: "-", changes: { linhas: x.rows.length, filtros: Object.fromEntries(sp) } }));
  const name = `${sp.get("paradas") ? "oportunidades-paradas" : "andamento"}-${dayKey(new Date())}`;
  if (pdf) {
    const buf = await renderOpportunityPdf(x);
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"`, "Cache-Control": "no-store" } });
  }
  const body = "﻿" + [OPP_EXPORT_HEAD, ...x.rows].map((r) => r.map(cell).join(";")).join("\r\n") + "\r\n"; // BOM: acentos no Excel
  return new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"`, "Cache-Control": "no-store" } });
}
