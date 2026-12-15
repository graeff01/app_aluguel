/**
 * Metas da locação (a planilha "Meta" da gestão no app): a meta de cada mês, com consultoras e imóveis previstos, e o
 * realizado informado no fechamento (depois do dia 5 do mês seguinte). O que faltou (ou sobrou) nos meses fechados é
 * redistribuído em partes iguais pelos meses que faltam — como a coluna "Redistribuição" da planilha.
 */
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { AppError } from "@/lib/errors";
import { assert, hasGlobalView, type AuthzActor } from "@/lib/authz";
import { dateOnlyFromKey, dayKey, startOfDayInTz } from "@/lib/time";
import { parseMoney } from "./pre-analysis";
import { sendAlerts } from "./alerts";
import { commercialRange } from "./commercial-month";

export const canManageGoals = (a: AuthzActor) => hasGlobalView(a);
/** O fechamento do mês anterior é pedido a partir deste dia. */
export const CLOSING_DAY = 6;
export const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

type Row = { month: number; targetCents: number; consultants: number | null; unitsTarget: number | null; actualCents: number | null; unitsActual: number | null; note: string | null; closedAt: Date | null };

const ym = (now: Date) => {
  const [y, m, d] = dayKey(now).split("-").map(Number);
  return { y, m, d };
};

/** Mês que precisa de fechamento agora (o anterior, a partir do dia 6), se ainda não foi fechado. */
export function closingDue(rows: { year: number; month: number; actualCents: number | null }[], now: Date) {
  const { y, m, d } = ym(now);
  if (d < CLOSING_DAY) return null;
  const prev = m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
  const row = rows.find((r) => r.year === prev.year && r.month === prev.month);
  return row && row.actualCents == null ? prev : null;
}

/** Monta o ano: meta ajustada de cada mês (com a redistribuição), diferença e o resumo. Sem banco (testável). */
export function buildGoalYear(year: number, rows: Row[], now: Date) {
  const { y, m } = ym(now);
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const months = Array.from({ length: 12 }, (_, i) => byMonth.get(i + 1)).filter((r): r is Row => !!r);
  const closed = months.filter((r) => r.actualCents != null);
  const open = months.filter((r) => r.actualCents == null);
  // o que faltou (positivo) ou sobrou (negativo) nos meses fechados, dividido igual pelos que faltam
  const shortfall = closed.reduce((a, r) => a + (r.targetCents - r.actualCents!), 0);
  const perOpen = open.length ? Math.round(shortfall / open.length) : 0;
  const annual = months.reduce((a, r) => a + r.targetCents, 0);
  const realized = closed.reduce((a, r) => a + r.actualCents!, 0);
  const ended = (month: number) => year < y || (year === y && month < m);
  const list = months.map((r) => {
    const adjusted = r.actualCents == null ? Math.max(0, r.targetCents + perOpen) : r.targetCents;
    const state: "closed" | "pending" | "current" | "future" = r.actualCents != null ? "closed" : ended(r.month) ? "pending" : year === y && r.month === m ? "current" : "future";
    return {
      ...r,
      label: MONTHS[r.month - 1],
      adjustedCents: adjusted,
      diffCents: r.actualCents != null ? r.actualCents - r.targetCents : null,
      pct: r.actualCents != null && r.targetCents ? r.actualCents / r.targetCents : null,
      perConsultantCents: r.consultants ? Math.round(adjusted / r.consultants) : null,
      state,
    };
  });
  return {
    year,
    months: list,
    annualCents: annual,
    realizedCents: realized,
    pct: annual ? realized / annual : 0,
    remainingCents: Math.max(0, annual - realized),
    openMonths: open.length,
    /** quanto precisa por mês, em média, nos meses que faltam */
    neededPerMonthCents: open.length ? Math.round(Math.max(0, annual - realized) / open.length) : 0,
    /** acima (positivo) ou abaixo (negativo) da meta nos meses fechados */
    balanceCents: -shortfall,
    perOpenCents: perOpen,
    unitsTarget: months.reduce((a, r) => a + (r.unitsTarget ?? 0), 0),
    unitsActual: closed.reduce((a, r) => a + (r.unitsActual ?? 0), 0),
  };
}

export async function goalYear(actor: AuthzActor, year: number, now = new Date()) {
  assert(canManageGoals(actor));
  const rows = await db.monthlyGoal.findMany({ where: { year }, orderBy: { month: "asc" } });
  const allRecent = await db.monthlyGoal.findMany({ where: { year: { in: [year - 1, year, year + 1] } }, select: { year: true, month: true, actualCents: true } });
  return { ...buildGoalYear(year, rows, now), due: closingDue(allRecent, now), hasGoals: rows.length > 0 };
}

/** Contratos assinados no mês (VGL do app): referência para o fechamento, não substitui o número oficial. */
export async function appMonthReference(year: number, month: number) {
  const from = startOfDayInTz(`${year}-${String(month).padStart(2, "0")}-01`);
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const signed = await db.opportunity.findMany({ where: { signedAt: { gte: from, lt: startOfDayInTz(next) }, status: { not: "LOST" } }, select: { contractValueCents: true } });
  return { contracts: signed.length, vglCents: signed.reduce((a, s) => a + (s.contractValueCents ?? 0), 0) };
}

const int = (v: string | undefined, max: number) => {
  const t = (v ?? "").trim();
  if (!t) return null;
  const n = Number(t.replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > max) throw new AppError("VALIDATION", "Confira os números.");
  return Math.round(n);
};

/** Metas do ano (os 12 meses; mês sem meta fica de fora). O realizado já informado é mantido. */
export async function saveGoalTargets(actor: AuthzActor, year: number, rows: { month: number; target: string; consultants?: string; units?: string }[]) {
  assert(canManageGoals(actor));
  if (!Number.isInteger(year) || year < 2024 || year > 2100) throw new AppError("VALIDATION", "Ano inválido.");
  const parsed = rows
    .filter((r) => r.target.trim())
    .map((r) => {
      const cents = parseMoney(r.target);
      if (!cents || r.month < 1 || r.month > 12) throw new AppError("VALIDATION", `Confira a meta de ${MONTHS[r.month - 1] ?? "um mês"}.`);
      return { month: r.month, targetCents: cents, consultants: int(r.consultants, 50), unitsTarget: int(r.units, 999) };
    });
  if (!parsed.length) throw new AppError("VALIDATION", "Preencha a meta de pelo menos um mês.");
  await db.$transaction(async (tx) => {
    for (const p of parsed) await tx.monthlyGoal.upsert({ where: { year_month: { year, month: p.month } }, update: { targetCents: p.targetCents, consultants: p.consultants, unitsTarget: p.unitsTarget }, create: { year, ...p } });
    // mês apagado da planilha e ainda sem fechamento: sai
    await tx.monthlyGoal.deleteMany({ where: { year, month: { notIn: parsed.map((p) => p.month) }, actualCents: null } });
    await audit(tx, { actorId: actor.id, action: "goals.saved", entityType: "MonthlyGoal", entityId: String(year), changes: { meses: parsed.length, total: parsed.reduce((a, p) => a + p.targetCents, 0) } });
  });
}

/** Fechamento do mês: o realizado (e imóveis locados). Só mês já terminado; pode corrigir depois. */
export async function closeGoalMonth(actor: AuthzActor, year: number, month: number, input: { actual: string; units?: string; note?: string; closedOn?: string }, now = new Date()) {
  assert(canManageGoals(actor));
  const row = await db.monthlyGoal.findUnique({ where: { year_month: { year, month } } });
  if (!row) throw new AppError("VALIDATION", "Este mês não tem meta. Monte as metas do ano primeiro.");
  const { y, m } = ym(now);
  if (year > y || (year === y && month >= m)) throw new AppError("INVALID_STATE", "O mês ainda não terminou: o fechamento é depois do dia 5 do mês seguinte.");
  const cents = input.actual.trim() === "0" ? 0 : parseMoney(input.actual);
  if (cents == null) throw new AppError("VALIDATION", "Informe o realizado do mês.", { actual: "Valor inválido. Ex.: 32.342,55" });
  // data do fechamento informada pela gestão (padrão: hoje); depois do fim do mês e não no futuro
  const monthEnd = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const closedOn = input.closedOn?.trim() || dayKey(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(closedOn) || closedOn < monthEnd || closedOn > dayKey(now)) throw new AppError("VALIDATION", "Confira a data do fechamento.", { closedOn: "Depois do fim do mês e até hoje." });
  const closedAt = new Date(`${closedOn}T15:00:00Z`);
  await db.$transaction(async (tx) => {
    await tx.monthlyGoal.update({ where: { id: row.id }, data: { actualCents: cents, unitsActual: int(input.units, 999), note: input.note?.trim().slice(0, 300) || null, closedAt, closedById: actor.id } });
    await audit(tx, { actorId: actor.id, action: "goals.month_closed", entityType: "MonthlyGoal", entityId: row.id, changes: { mes: `${year}-${month}`, realizado: cents } });
    // a data do fechamento também é o fechamento comercial do mês (contratos assinados até ela contam no mês)
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (closedOn <= `${monthEnd.slice(0, 7)}-20`) await tx.commercialClose.upsert({ where: { month: key }, update: { closesOn: dateOnlyFromKey(closedOn), updatedById: actor.id }, create: { month: key, closesOn: dateOnlyFromKey(closedOn), updatedById: actor.id } });
  });
}

/** A partir do dia 6: avisa a gestão (no sino, até abrir) que o mês anterior espera o fechamento. */
export async function sendGoalClosingReminder(now = new Date()) {
  const { y } = ym(now);
  const rows = await db.monthlyGoal.findMany({ where: { year: { in: [y - 1, y] } }, select: { year: true, month: true, actualCents: true } });
  const due = closingDue(rows, now);
  if (!due) return 0;
  const tag = `meta-fechamento-${due.year}-${due.month}`;
  // uma vez por dia (até fechar): o aviso fica no sino e vai ao celular
  if (await db.alert.findFirst({ where: { tag, createdAt: { gte: startOfDayInTz(dayKey(now)) } }, select: { id: true } })) return 0;
  const managers = (await db.user.findMany({ where: { role: { in: ["MANAGER", "ADMIN"] }, active: true }, select: { id: true } })).map((u) => u.id);
  return sendAlerts(managers, { title: `Fechamento de ${MONTHS[due.month - 1]}: informe o realizado`, body: "Com o realizado, o app reajusta a meta dos próximos meses.", url: `/metas?ano=${due.year}`, tag }, { now });
}

/** Mês comercial em andamento (até o fechamento do mês anterior, ainda vale o anterior). */
async function currentCommercialMonth(now: Date) {
  const today = dayKey(now);
  const key = today.slice(0, 7);
  const [y, m] = key.split("-").map(Number);
  const prevKey = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const prev = await commercialRange(prevKey);
  if (today <= prev.to) return { key: prevKey, ...prev };
  return { key, ...(await commercialRange(key)) };
}

/**
 * Meta individual do mês: a meta do mês (já reajustada) dividida pelas consultoras, em R$ e em imóveis locados
 * (ex.: 18 imóveis e 2 consultoras = 9 cada). O realizado vem dos contratos assinados no app no mês comercial, pela
 * consultora registrada no fechamento (a mesma conta dos Fechamentos do painel).
 */
export async function individualGoals(now = new Date(), onlyUserId?: string) {
  const cm = await currentCommercialMonth(now);
  const [year, month] = cm.key.split("-").map(Number);
  const rows = await db.monthlyGoal.findMany({ where: { year }, orderBy: { month: "asc" } });
  const row = buildGoalYear(year, rows, now).months.find((r) => r.month === month);
  if (!row) return null;
  // quem saiu durante o mês continua no quadro do mês (com o que fechou até sair)
  const consultants = await db.user.findMany({
    where: { role: "CONSULTANT", OR: [{ active: true }, { deactivatedAt: { gte: dateOnlyFromKey(cm.from) } }], ...(onlyUserId ? { id: onlyUserId } : {}) },
    select: { id: true, name: true, active: true },
    orderBy: { name: "asc" },
  });
  const headcount = row.consultants || (onlyUserId ? await db.user.count({ where: { role: "CONSULTANT", active: true } }) : consultants.filter((c) => c.active).length);
  if (!headcount) return null;
  const signed = await db.opportunity.findMany({
    where: { status: "CLOSED_WON", closedAt: { gte: dateOnlyFromKey(cm.from), lte: dateOnlyFromKey(cm.to) }, closedResponsibleId: { in: consultants.map((c) => c.id) } },
    select: { closedResponsibleId: true, contractValueCents: true },
  });
  const targetCents = Math.round(row.adjustedCents / headcount);
  const unitsTarget = row.unitsTarget ? Math.round(row.unitsTarget / headcount) : null;
  return {
    month,
    year,
    label: MONTHS[month - 1],
    from: cm.from,
    to: cm.to,
    targetCents,
    unitsTarget,
    people: consultants.map((c) => {
      const mine = signed.filter((s) => s.closedResponsibleId === c.id);
      const doneCents = mine.reduce((a, s) => a + (s.contractValueCents ?? 0), 0);
      return { id: c.id, name: c.name, doneCents, units: mine.length, pct: targetCents ? doneCents / targetCents : 0, missingCents: Math.max(0, targetCents - doneCents) };
    }),
  };
}
