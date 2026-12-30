/**
 * Férias da equipe (área da gestão): para cada pessoa, os períodos aquisitivos com os dias de direito, o que já tirou,
 * o saldo e o prazo para tirar. O app avisa a gestão quando o prazo está chegando (60, 30 e 7 dias) e quando venceu
 * com saldo. No dia em que as férias começam, a pessoa entra como ausente ("Férias") e o rodízio a pula.
 */
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { AppError, notFound } from "@/lib/errors";
import { assert, hasGlobalView, type AuthzActor } from "@/lib/authz";
import {
  addDays,
  dateOnlyFromKey,
  dateOnlyKey,
  dayKey,
  isDayKey,
} from "@/lib/time";
import { sendAlerts } from "./alerts";

export const canManageVacations = (a: AuthzActor) => hasGlobalView(a);
/** A partir de quantos dias antes do prazo o período aparece como "vencendo". */
export const VACATION_WARN_DAYS = 60;
const REMIND_AT = [60, 30, 7] as const;

/** Dias corridos entre duas datas, início e fim inclusive. */
export function daysBetween(from: string, to: string) {
  return (
    Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86400_000,
    ) + 1
  );
}

/** Soma meses a uma data (YYYY-MM-DD); dia que não existe no mês cai no último dia. */
export function addMonths(key: string, n: number) {
  const [y, m, d] = key.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last)))
    .toISOString()
    .slice(0, 10);
}

/** Período aquisitivo padrão: 12 meses a partir do início; prazo para tirar: 12 meses depois do fim. */
export function defaultPeriod(startsOn: string) {
  const endsOn = addDays(addMonths(startsOn, 12), -1);
  return { endsOn, deadlineOn: addMonths(endsOn, 12) };
}

export type VacationStatus =
  | "accruing"
  | "ok"
  | "due_soon"
  | "overdue"
  | "done";
export const VACATION_STATUS_LABEL: Record<VacationStatus, string> = {
  accruing: "Em aquisição",
  ok: "No prazo",
  due_soon: "Prazo vencendo",
  overdue: "Prazo vencido",
  done: "Quitado",
};

export function periodStatus(
  p: { endsOn: string; deadlineOn: string; balance: number },
  today: string,
): VacationStatus {
  if (p.balance <= 0) return "done";
  if (p.deadlineOn < today) return "overdue";
  if (p.endsOn >= today) return "accruing";
  if (daysBetween(today, p.deadlineOn) - 1 <= VACATION_WARN_DAYS)
    return "due_soon";
  return "ok";
}

const parseDays = (raw: string | undefined, fallback: number) => {
  if (!raw?.trim()) return fallback;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1 || n > 60)
    throw new AppError("VALIDATION", "Dias inválidos.", {
      days: "Informe de 1 a 60 dias.",
    });
  return n;
};
const br = (k: string) => k.split("-").reverse().join("/");

export async function addVacationPeriod(
  actor: AuthzActor,
  input: {
    userId: string;
    startsOn: string;
    endsOn?: string;
    deadlineOn?: string;
    days?: string;
    note?: string;
  },
) {
  assert(canManageVacations(actor));
  const user = await db.user.findUnique({
    where: { id: input.userId },
    select: { id: true },
  });
  if (!user) throw notFound();
  if (!isDayKey(input.startsOn))
    throw new AppError("VALIDATION", "Data inválida.", {
      startsOn: "Informe o início do período.",
    });
  const def = defaultPeriod(input.startsOn);
  const endsOn = input.endsOn?.trim() ? input.endsOn.trim() : def.endsOn;
  if (!isDayKey(endsOn) || endsOn <= input.startsOn)
    throw new AppError("VALIDATION", "Data inválida.", {
      endsOn: "O fim precisa ser depois do início.",
    });
  const deadlineOn = input.deadlineOn?.trim()
    ? input.deadlineOn.trim()
    : input.endsOn?.trim()
      ? addMonths(endsOn, 12)
      : def.deadlineOn;
  if (!isDayKey(deadlineOn) || deadlineOn < endsOn)
    throw new AppError("VALIDATION", "Data inválida.", {
      deadlineOn: "O prazo precisa ser depois do fim do período.",
    });
  const days = parseDays(input.days, 30);
  return db.$transaction(async (tx) => {
    const p = await tx.vacationPeriod.create({
      data: {
        userId: user.id,
        startsOn: dateOnlyFromKey(input.startsOn),
        endsOn: dateOnlyFromKey(endsOn),
        deadlineOn: dateOnlyFromKey(deadlineOn),
        days,
        note: input.note?.trim().slice(0, 300) || null,
      },
    });
    await audit(tx, {
      actorId: actor.id,
      action: "vacation.period_added",
      entityType: "User",
      entityId: user.id,
      changes: {
        inicio: input.startsOn,
        fim: endsOn,
        prazo: deadlineOn,
        dias: days,
      },
    });
    return p;
  });
}

export async function updateVacationPeriod(
  actor: AuthzActor,
  periodId: string,
  input: { deadlineOn?: string; days?: string; note?: string },
) {
  assert(canManageVacations(actor));
  const p = await db.vacationPeriod.findUnique({
    where: { id: periodId },
    include: { leaves: { select: { days: true } } },
  });
  if (!p) throw notFound();
  const deadlineOn = input.deadlineOn?.trim() || dateOnlyKey(p.deadlineOn);
  if (!isDayKey(deadlineOn) || deadlineOn < dateOnlyKey(p.endsOn))
    throw new AppError("VALIDATION", "Data inválida.", {
      deadlineOn: "O prazo precisa ser depois do fim do período.",
    });
  const days = parseDays(input.days, p.days);
  const taken = p.leaves.reduce((a, l) => a + l.days, 0);
  if (days < taken)
    throw new AppError(
      "VALIDATION",
      `Já foram tirados ${taken} dias neste período.`,
      { days: `Mínimo ${taken}.` },
    );
  await db.$transaction(async (tx) => {
    await tx.vacationPeriod.update({
      where: { id: p.id },
      data: {
        deadlineOn: dateOnlyFromKey(deadlineOn),
        days,
        note:
          input.note === undefined
            ? p.note
            : input.note.trim().slice(0, 300) || null,
      },
    });
    await audit(tx, {
      actorId: actor.id,
      action: "vacation.period_updated",
      entityType: "User",
      entityId: p.userId,
      changes: { prazo: deadlineOn, dias: days },
    });
  });
}

export async function deleteVacationPeriod(
  actor: AuthzActor,
  periodId: string,
) {
  assert(canManageVacations(actor));
  const p = await db.vacationPeriod.findUnique({ where: { id: periodId } });
  if (!p) throw notFound();
  await db.$transaction(async (tx) => {
    await tx.vacationPeriod.delete({ where: { id: p.id } });
    await audit(tx, {
      actorId: actor.id,
      action: "vacation.period_deleted",
      entityType: "User",
      entityId: p.userId,
      changes: { inicio: dateOnlyKey(p.startsOn), fim: dateOnlyKey(p.endsOn) },
    });
  });
}

export async function addVacationLeave(
  actor: AuthzActor,
  input: { periodId: string; startsOn: string; endsOn: string; note?: string },
  now = new Date(),
) {
  assert(canManageVacations(actor));
  if (!isDayKey(input.startsOn))
    throw new AppError("VALIDATION", "Data inválida.", {
      startsOn: "Informe o primeiro dia.",
    });
  if (!isDayKey(input.endsOn) || input.endsOn < input.startsOn)
    throw new AppError("VALIDATION", "Data inválida.", {
      endsOn: "O último dia precisa ser depois do primeiro.",
    });
  const days = daysBetween(input.startsOn, input.endsOn);
  const leave = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "VacationPeriod" WHERE id = ${input.periodId} FOR UPDATE`;
    const p = await tx.vacationPeriod.findUnique({
      where: { id: input.periodId },
      include: { leaves: true },
    });
    if (!p) throw notFound();
    const taken = p.leaves.reduce((a, l) => a + l.days, 0);
    if (taken + days > p.days)
      throw new AppError(
        "VALIDATION",
        `Saldo insuficiente: restam ${p.days - taken} dias neste período.`,
        { endsOn: `São ${days} dias; restam ${p.days - taken}.` },
      );
    // mesma pessoa não tira dois períodos de férias sobrepostos
    const clash = await tx.vacationLeave.findFirst({
      where: {
        period: { userId: p.userId },
        startsOn: { lte: dateOnlyFromKey(input.endsOn) },
        endsOn: { gte: dateOnlyFromKey(input.startsOn) },
      },
      select: { startsOn: true, endsOn: true },
    });
    if (clash)
      throw new AppError(
        "VALIDATION",
        `Já há férias de ${br(dateOnlyKey(clash.startsOn))} a ${br(dateOnlyKey(clash.endsOn))}.`,
        { startsOn: "Datas se sobrepõem a outras férias." },
      );
    const l = await tx.vacationLeave.create({
      data: {
        periodId: p.id,
        startsOn: dateOnlyFromKey(input.startsOn),
        endsOn: dateOnlyFromKey(input.endsOn),
        days,
        note: input.note?.trim().slice(0, 300) || null,
      },
    });
    await audit(tx, {
      actorId: actor.id,
      action: "vacation.leave_added",
      entityType: "User",
      entityId: p.userId,
      changes: { de: input.startsOn, ate: input.endsOn, dias: days },
    });
    return { ...l, userId: p.userId };
  });
  await applyVacationAway(now, leave.userId);
  return leave;
}

export async function deleteVacationLeave(actor: AuthzActor, leaveId: string) {
  assert(canManageVacations(actor));
  const l = await db.vacationLeave.findUnique({
    where: { id: leaveId },
    include: { period: { select: { userId: true } } },
  });
  if (!l) throw notFound();
  await db.$transaction(async (tx) => {
    await tx.vacationLeave.delete({ where: { id: l.id } });
    await audit(tx, {
      actorId: actor.id,
      action: "vacation.leave_deleted",
      entityType: "User",
      entityId: l.period.userId,
      changes: { de: dateOnlyKey(l.startsOn), ate: dateOnlyKey(l.endsOn) },
    });
  });
}

export type VacationPeriodRow = {
  id: string;
  startsOn: string;
  endsOn: string;
  deadlineOn: string;
  days: number;
  taken: number;
  scheduled: number;
  balance: number;
  status: VacationStatus;
  daysToDeadline: number;
  note: string | null;
  leaves: {
    id: string;
    startsOn: string;
    endsOn: string;
    days: number;
    note: string | null;
    upcoming: boolean;
  }[];
};
export type VacationPerson = {
  id: string;
  name: string;
  role: string;
  active: boolean;
  periods: VacationPeriodRow[];
  balance: number;
  onLeave: { endsOn: string } | null;
  next: { startsOn: string; endsOn: string } | null;
  worst: VacationStatus | null;
};

const SEVERITY: VacationStatus[] = [
  "overdue",
  "due_soon",
  "ok",
  "accruing",
  "done",
];

/** Quem está na lista de férias: consultoras ativas por padrão; a gestão inclui ou tira qualquer pessoa. */
export const VACATION_LIST_WHERE = {
  active: true,
  OR: [{ vacationList: true }, { vacationList: null, role: "CONSULTANT" as const }],
};

/** Pessoas ativas fora da lista (para "Adicionar pessoa"). */
export async function vacationCandidates(actor: AuthzActor) {
  assert(canManageVacations(actor));
  // filtro em JS: NOT(...) com vacationList nulo vira NULL no SQL e excluiria todo mundo
  const users = await db.user.findMany({
    where: { active: true, role: { not: "ADMIN" } },
    select: { id: true, name: true, role: true, vacationList: true },
    orderBy: { name: "asc" },
  });
  return users
    .filter((u) => !(u.vacationList === true || (u.vacationList === null && u.role === "CONSULTANT")))
    .map(({ id, name, role }) => ({ id, name, role }));
}

/** Gestão inclui ou tira uma pessoa da lista de férias (os períodos cadastrados ficam guardados). */
export async function setVacationListed(actor: AuthzActor, userId: string, listed: boolean) {
  assert(canManageVacations(actor));
  const u = await db.user.findUnique({ where: { id: userId }, select: { id: true, name: true } });
  if (!u) throw notFound();
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: u.id }, data: { vacationList: listed } });
    await audit(tx, { actorId: actor.id, action: listed ? "vacation.listed" : "vacation.unlisted", entityType: "User", entityId: u.id });
  });
  return u.name.split(" ")[0];
}

/** Visão da área de férias, com saldo e prazos, de quem está na lista. */
export async function vacationOverview(
  actor: AuthzActor,
  now = new Date(),
): Promise<VacationPerson[]> {
  assert(canManageVacations(actor));
  const today = dayKey(now);
  const users = await db.user.findMany({
    where: VACATION_LIST_WHERE,
    select: {
      id: true,
      name: true,
      role: true,
      active: true,
      vacationPeriods: {
        orderBy: { startsOn: "asc" },
        include: { leaves: { orderBy: { startsOn: "asc" } } },
      },
    },
    orderBy: { name: "asc" },
  });
  return users.map((u) => {
    let onLeave: VacationPerson["onLeave"] = null;
    let next: VacationPerson["next"] = null;
    const periods = u.vacationPeriods.map((p) => {
      const leaves = p.leaves.map((l) => {
        const s = dateOnlyKey(l.startsOn);
        const e = dateOnlyKey(l.endsOn);
        if (s <= today && e >= today) onLeave = { endsOn: e };
        if (s > today && (!next || s < next.startsOn))
          next = { startsOn: s, endsOn: e };
        return {
          id: l.id,
          startsOn: s,
          endsOn: e,
          days: l.days,
          note: l.note,
          upcoming: s > today,
        };
      });
      const total = leaves.reduce((a, l) => a + l.days, 0);
      const scheduled = leaves
        .filter((l) => l.upcoming)
        .reduce((a, l) => a + l.days, 0);
      const row = {
        id: p.id,
        startsOn: dateOnlyKey(p.startsOn),
        endsOn: dateOnlyKey(p.endsOn),
        deadlineOn: dateOnlyKey(p.deadlineOn),
        days: p.days,
        taken: total - scheduled,
        scheduled,
        balance: p.days - total,
        note: p.note,
        leaves,
      };
      return {
        ...row,
        status: periodStatus(row, today),
        daysToDeadline: daysBetween(today, row.deadlineOn) - 1,
      };
    });
    const open = periods.filter((p) => p.status !== "done");
    const worst = open.length
      ? (SEVERITY.find((s) => open.some((p) => p.status === s)) ?? null)
      : null;
    return {
      id: u.id,
      name: u.name,
      role: u.role,
      active: u.active,
      periods,
      balance: periods
        .filter((p) => p.status !== "accruing")
        .reduce((a, p) => a + Math.max(0, p.balance), 0),
      onLeave,
      next,
      worst,
    };
  });
}

/** Contagem para o menu/painel: períodos com saldo vencendo ou vencidos (pessoas ativas). */
export async function vacationAlertsCount(now = new Date()) {
  const today = dayKey(now);
  const limit = addDays(today, VACATION_WARN_DAYS);
  const rows = await db.vacationPeriod.findMany({
    where: {
      deadlineOn: { lte: dateOnlyFromKey(limit) },
      endsOn: { lt: dateOnlyFromKey(today) },
      user: VACATION_LIST_WHERE,
    },
    select: { days: true, leaves: { select: { days: true } } },
  });
  return rows.filter((r) => r.days > r.leaves.reduce((a, l) => a + l.days, 0))
    .length;
}

/**
 * Avisos à gestão (no sino e no celular): saldo de férias com prazo em 60, 30 e 7 dias e prazo vencido.
 * Cada marco avisa uma vez por período.
 */
export async function sendVacationReminders(now = new Date()) {
  const today = dayKey(now);
  const rows = await db.vacationPeriod.findMany({
    where: {
      deadlineOn: { lte: dateOnlyFromKey(addDays(today, REMIND_AT[0])) },
      endsOn: { lt: dateOnlyFromKey(today) },
      user: VACATION_LIST_WHERE,
    },
    select: {
      id: true,
      days: true,
      deadlineOn: true,
      user: { select: { name: true } },
      leaves: { select: { days: true } },
    },
  });
  let sent = 0;
  let managers: string[] | null = null;
  for (const r of rows) {
    const balance = r.days - r.leaves.reduce((a, l) => a + l.days, 0);
    if (balance <= 0) continue;
    const deadline = dateOnlyKey(r.deadlineOn);
    const left = daysBetween(today, deadline) - 1;
    const mark =
      left < 0 ? "vencido" : String(REMIND_AT.filter((d) => left <= d).at(-1));
    const tag = `ferias-${r.id}-${mark}`;
    if (await db.alert.findFirst({ where: { tag }, select: { id: true } }))
      continue;
    managers ??= (
      await db.user.findMany({
        where: { role: { in: ["MANAGER", "ADMIN"] }, active: true },
        select: { id: true },
      })
    ).map((u) => u.id);
    const first = r.user.name.split(" ")[0];
    const title =
      left < 0
        ? `Férias vencidas: ${first}`
        : `Férias de ${first}: prazo em ${left} dia${left === 1 ? "" : "s"}`;
    const body =
      left < 0
        ? `O prazo terminou em ${br(deadline)} e ainda há ${balance} dias de saldo.`
        : `Saldo de ${balance} dias para tirar até ${br(deadline)}.`;
    sent += await sendAlerts(
      managers,
      { title, body, url: "/config/ferias", tag },
      { now },
    );
  }
  return sent;
}

/**
 * Férias que começam hoje (ou já em curso): a pessoa fica ausente até o último dia, com motivo "Férias"
 * (o rodízio pula e o pré-atendimento vê). Não encurta uma ausência maior já marcada.
 */
export async function applyVacationAway(now = new Date(), onlyUserId?: string) {
  const today = dateOnlyFromKey(dayKey(now));
  const current = await db.vacationLeave.findMany({
    where: {
      startsOn: { lte: today },
      endsOn: { gte: today },
      period: {
        user: { active: true, ...(onlyUserId ? { id: onlyUserId } : {}) },
      },
    },
    select: {
      endsOn: true,
      period: {
        select: { userId: true, user: { select: { awayUntil: true } } },
      },
    },
  });
  let n = 0;
  for (const l of current) {
    const until = l.period.user.awayUntil;
    if (until && until >= l.endsOn) continue;
    await db.user.update({
      where: { id: l.period.userId },
      data: { awayUntil: l.endsOn, awayReason: "Férias" },
    });
    n++;
  }
  return n;
}
