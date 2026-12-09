/**
 * Pré-análise em nome de outra pessoa (ex.: a esposa visitou e a pré-análise saiu no nome do marido): liga a
 * pré-análise à visita de quem foi ver o imóvel, para virar um processo só. A Jasmin (pré-atendimento), a consultora
 * ou a gestão podem ligar. A pré-análise passa a ser da consultora que está com a visita.
 */
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { AppError, notFound } from "@/lib/errors";
import { assert, hasGlobalView, isPreService, type AuthzActor } from "@/lib/authz";
import { notifyUser } from "./notify";

function canLink(a: AuthzActor, pre: { consultantId: string }, visit?: { consultantId: string | null }) {
  if (isPreService(a) || hasGlobalView(a)) return true;
  return a.role === "CONSULTANT" && (pre.consultantId === a.id || visit?.consultantId === a.id);
}

/** Visitas para ligar: busca por nome, telefone ou código do imóvel (últimos 120 dias e futuras). */
export async function linkCandidates(actor: AuthzActor, preId: string, q: string, now = new Date()) {
  const pre = await db.preAnalysis.findUnique({ where: { id: preId }, select: { consultantId: true } });
  if (!pre) throw notFound();
  assert(canLink(actor, pre));
  const t = q.trim();
  if (t.length < 2) return [];
  const digits = t.replace(/\D/g, "");
  return db.visit.findMany({
    where: {
      excluded: false,
      // "not" sozinho no Prisma deixa de fora as visitas sem pré-análise (NULL)
      AND: [{ OR: [{ preAnalysisId: null }, { preAnalysisId: { not: preId } }] }],
      scheduledStart: { gte: new Date(now.getTime() - 120 * 86400_000) },
      ...(isPreService(actor) || hasGlobalView(actor) ? {} : { consultantId: actor.id }),
      OR: [
        { clientName: { contains: t, mode: "insensitive" } },
        { propertyCode: { contains: t, mode: "insensitive" } },
        ...(digits.length >= 4 ? [{ phoneNormalized: { contains: digits } }] : []),
      ],
    },
    orderBy: { scheduledStart: "desc" },
    take: 8,
    select: { id: true, clientName: true, propertyCode: true, scheduledStart: true, status: true, preAnalysisId: true, consultant: { select: { name: true } } },
  });
}

export async function linkPreAnalysisVisit(actor: AuthzActor, preId: string, visitId: string) {
  const [pre, visit] = await Promise.all([
    db.preAnalysis.findUnique({ where: { id: preId }, select: { id: true, consultantId: true, fullName: true, purgedAt: true } }),
    db.visit.findUnique({ where: { id: visitId }, select: { id: true, consultantId: true, clientName: true, preAnalysisId: true, excluded: true } }),
  ]);
  if (!pre || !visit || visit.excluded) throw notFound();
  assert(canLink(actor, pre, visit));
  if (visit.preAnalysisId === pre.id) return { moved: false };
  if (visit.preAnalysisId) throw new AppError("INVALID_STATE", "Esta visita já está ligada a outra pré-análise.");
  // a pré-análise vai para a consultora que está com a visita
  const moveTo = visit.consultantId && visit.consultantId !== pre.consultantId ? visit.consultantId : null;
  await db.$transaction(async (tx) => {
    await tx.visit.update({ where: { id: visit.id }, data: { preAnalysisId: pre.id } });
    if (moveTo) await tx.preAnalysis.update({ where: { id: pre.id }, data: { consultantId: moveTo } });
    await audit(tx, { actorId: actor.id, action: "preanalysis.visit_linked", entityType: "PreAnalysis", entityId: pre.id, changes: { visita: visit.id, ...(moveTo ? { consultora: { de: pre.consultantId, para: moveTo } } : {}) } });
  });
  if (moveTo && moveTo !== actor.id) {
    await notifyUser(moveTo, { title: "Pré-análise ligada à sua visita", body: `${pre.fullName} (titular) foi ligado à visita de ${visit.clientName ?? "seu cliente"}. Toque para ver.`.slice(0, 180), url: `/pre-analises/${pre.id}`, tag: `pre-${pre.id}` });
  }
  return { moved: !!moveTo };
}

export async function unlinkPreAnalysisVisit(actor: AuthzActor, preId: string, visitId: string) {
  const [pre, visit] = await Promise.all([
    db.preAnalysis.findUnique({ where: { id: preId }, select: { id: true, consultantId: true } }),
    db.visit.findUnique({ where: { id: visitId }, select: { id: true, consultantId: true, preAnalysisId: true } }),
  ]);
  if (!pre || !visit || visit.preAnalysisId !== pre.id) throw notFound();
  assert(canLink(actor, pre, visit));
  await db.$transaction(async (tx) => {
    await tx.visit.update({ where: { id: visit.id }, data: { preAnalysisId: null } });
    await audit(tx, { actorId: actor.id, action: "preanalysis.visit_unlinked", entityType: "PreAnalysis", entityId: pre.id, changes: { visita: visit.id } });
  });
}

export function canLinkPreAnalysis(a: AuthzActor, pre: { consultantId: string }) {
  return canLink(a, pre);
}
