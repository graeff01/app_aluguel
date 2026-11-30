/**
 * Mês comercial: o mês "fecha" num dia do mês seguinte (ex.: outubro fechou em 05/11) e os contratos assinados até
 * esse dia contam no mês. A gestão informa a data de cada fechamento; sem data, vale o mês do calendário.
 */
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { AppError } from "@/lib/errors";
import { assert, hasGlobalView, type AuthzActor } from "@/lib/authz";
import { addDays, dateOnlyFromKey, dateOnlyKey, isDayKey } from "@/lib/time";

const shift = (key: string, d: number) => {
  const [y, m] = key.split("-").map(Number);
  const t = y * 12 + (m - 1) + d;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};
const lastDay = (key: string) => addDays(`${shift(key, 1)}-01`, -1);

/** Período comercial de um mês "YYYY-MM" (dias inclusivos): do dia seguinte ao fechamento anterior até o fechamento. */
export function commercialRangeOf(key: string, closes: Map<string, string>) {
  const prev = closes.get(shift(key, -1));
  const own = closes.get(key);
  return { from: prev ? addDays(prev, 1) : `${key}-01`, to: own ?? lastDay(key), closed: !!own, closesOn: own ?? null };
}

export async function commercialRange(key: string) {
  const rows = await db.commercialClose.findMany({ where: { month: { in: [key, shift(key, -1)] } } });
  return commercialRangeOf(key, new Map(rows.map((r) => [r.month, dateOnlyKey(r.closesOn)])));
}

/** Período do painel é um mês do calendário (do dia 1 até o fim ou até hoje)? Devolve o mês. */
export function wholeMonthOf(from: string, to: string) {
  if (!isDayKey(from) || !isDayKey(to) || !from.endsWith("-01")) return null;
  const key = from.slice(0, 7);
  return to.slice(0, 7) === key ? key : null;
}

/** A gestão informa (ou corrige) a data de fechamento do mês: entre o dia 20 do mês e o dia 20 do mês seguinte. */
export async function setCommercialClose(actor: AuthzActor, key: string, closesOn: string) {
  assert(hasGlobalView(actor));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) throw new AppError("VALIDATION", "Mês inválido.");
  if (!isDayKey(closesOn) || closesOn < `${key}-20` || closesOn > `${shift(key, 1)}-20`) throw new AppError("VALIDATION", "Confira a data do fechamento.", { closesOn: "Entre o dia 20 do mês e o dia 20 do mês seguinte." });
  await db.$transaction(async (tx) => {
    await tx.commercialClose.upsert({ where: { month: key }, update: { closesOn: dateOnlyFromKey(closesOn), updatedById: actor.id }, create: { month: key, closesOn: dateOnlyFromKey(closesOn), updatedById: actor.id } });
    await audit(tx, { actorId: actor.id, action: "commercial_close.set", entityType: "CommercialClose", entityId: key, changes: { fechamento: closesOn } });
  });
}
