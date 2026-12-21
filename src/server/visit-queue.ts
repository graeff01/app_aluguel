/**
 * Vez das visitas: a próxima é a consultora que está há mais tempo sem receber uma visita nova (agendada pelo
 * pré-atendimento, pela gestão ou pela agenda central). Não contam: remarcações, imóveis extras do mesmo horário,
 * visitas excluídas e as que a própria consultora agendou. Ausente (folga, férias, atestado) e quem já saiu da equipe
 * ficam fora da vez; na volta não há compensação (só a próxima).
 */
import { db } from "@/lib/db";
import { isAway } from "./pre-analysis";
import { hasLeft } from "./team-exit";

export async function visitQueue(now = new Date()) {
  const consultants = (await db.user.findMany({ where: { role: "CONSULTANT", active: true }, select: { id: true, name: true, awayUntil: true, leavesOn: true }, orderBy: { name: "asc" } })).filter((c) => !hasLeft(c.leavesOn, now));
  if (!consultants.length) return new Map<string, { isNext: boolean; lastAt: Date | null }>();
  const recent = await db.visit.findMany({
    where: { consultantId: { in: consultants.map((c) => c.id) }, excluded: false, rescheduledFromId: null, companionOfId: null, createdAt: { gte: new Date(now.getTime() - 90 * 86400_000), lte: now } },
    select: { consultantId: true, scheduledById: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  const lastAt = new Map<string, Date>();
  for (const v of recent) if (v.consultantId && v.scheduledById !== v.consultantId && !lastAt.has(v.consultantId)) lastAt.set(v.consultantId, v.createdAt);
  const available = consultants.some((c) => !isAway(c.awayUntil, now)) ? consultants.filter((c) => !isAway(c.awayUntil, now)) : consultants;
  const next = [...available].sort((a, b) => (lastAt.get(a.id)?.getTime() ?? 0) - (lastAt.get(b.id)?.getTime() ?? 0) || a.name.localeCompare(b.name))[0];
  return new Map(consultants.map((c) => [c.id, { isNext: c.id === next.id, lastAt: lastAt.get(c.id) ?? null }]));
}
