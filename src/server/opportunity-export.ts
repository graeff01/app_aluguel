/**
 * Lista do Andamento para baixar (Excel ou PDF), com os mesmos filtros da tela: situação, responsável, cliente/imóvel,
 * "só paradas" e "contrato assinado em" (mês comercial).
 */
import { getSettings } from "@/lib/settings";
import { fmt } from "@/lib/time";
import { situationLabel } from "@/lib/deal-stages";
import type { AuthzActor } from "@/lib/authz";
import { db } from "@/lib/db";
import { listOpportunities } from "./queries";
import { lastActivityOf } from "./insights";
import { commercialRange } from "./commercial-month";

export const OPP_EXPORT_HEAD = ["Cliente", "Imóvel", "Responsável", "Situação", "Parado há (dias)", "Última movimentação", "1ª visita", "Visitas", "Contrato assinado em"];

export async function opportunityExport(actor: AuthzActor, sp: URLSearchParams, now = new Date()) {
  const settings = await getSettings();
  const mes = sp.get("assinado");
  const commercial = mes && /^\d{4}-\d{2}$/.test(mes) ? await commercialRange(mes) : null;
  const signedFrom = commercial?.from ?? sp.get("de") ?? undefined;
  const signedTo = commercial?.to ?? sp.get("ate") ?? undefined;
  const opps = await listOpportunities(actor, { status: sp.get("situacao") ?? undefined, consultantId: sp.get("consultora") ?? undefined, q: sp.get("q") ?? undefined, ...(signedFrom || signedTo ? { signedFrom, signedTo } : {}) });
  const rows = opps
    .map((o) => {
      const last = lastActivityOf(o);
      const idleDays = Math.floor((now.getTime() - Math.max(o.stageChangedAt.getTime(), last.getTime())) / 86400_000);
      const active = o.status === "FOLLOW_UP" || o.status === "DOCS_REVIEW";
      return { o, last, idleDays, stale: active && idleDays >= settings.staleOpportunityDays };
    })
    .filter((r) => !sp.get("paradas") || r.stale)
    .sort((a, b) => (sp.get("paradas") ? b.idleDays - a.idleDays : 0));
  const consultant = sp.get("consultora") ? (await db.user.findUnique({ where: { id: sp.get("consultora")! }, select: { name: true } }))?.name : null;
  const filters = [
    sp.get("paradas") ? `paradas há ${settings.staleOpportunityDays}+ dias` : null,
    commercial ? `contratos de ${mes!.split("-").reverse().join("/")} (${commercial.from.split("-").reverse().slice(0, 2).join("/")} a ${commercial.to.split("-").reverse().slice(0, 2).join("/")})` : null,
    consultant ?? null,
    sp.get("q") ? `busca “${sp.get("q")}”` : null,
  ].filter(Boolean);
  return {
    title: sp.get("paradas") ? "Oportunidades paradas" : "Andamento",
    subtitle: filters.length ? filters.join(" · ") : "todas as abertas",
    rows: rows.map(({ o, last, idleDays, stale }) => [
      o.client.name,
      o.property.code,
      o.responsible?.name ?? "sem responsável",
      situationLabel(o),
      stale || o.status === "FOLLOW_UP" || o.status === "DOCS_REVIEW" ? String(idleDays) : "",
      fmt.date(last),
      fmt.date(o.firstDoneVisitAt),
      String(o._count.visits),
      o.status === "CLOSED_WON" && o.closedAt ? fmt.date(new Date(o.closedAt.getTime() + 15 * 3600_000)) : "",
    ]),
  };
}
