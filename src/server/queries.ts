/**
 * Consultas de leitura — todas aplicam o escopo de autorização (visitScope/opportunityScope) no servidor.
 */
import type { Prisma } from "@/generated/prisma/client";
import { DEAL_STAGES } from "@/lib/deal-stages";
import { db } from "@/lib/db";
import { notFound } from "@/lib/errors";
import { canViewVisit, hasGlobalView, opportunityScope, visitScope, type AuthzActor } from "@/lib/authz";
import { getSettings } from "@/lib/settings";
import { addDays, dateOnlyKey, dayKey, endOfDayInTz, isDayKey, startOfDayInTz } from "@/lib/time";
import { commercialRange, wholeMonthOf } from "./commercial-month";
import { computeMetrics, type MetricOpportunity, type MetricVisit } from "@/lib/metrics";
import type { VisitStatus } from "@/generated/prisma/enums";
import { withRevisits, type Revisit } from "./revisits";

export const visitListSelect = {
  id: true,
  origin: true,
  scheduledStart: true,
  scheduledEnd: true,
  clientName: true,
  phoneRaw: true,
  phoneNormalized: true,
  propertyCode: true,
  status: true,
  evaluation: true,
  consultantId: true,
  assignmentStatus: true,
  syncConflict: true,
  excluded: true,
  autoCanceled: true,
  version: true,
  clientId: true,
  scheduledById: true,
  rescheduledFromId: true,
  rescheduledFrom: { select: { scheduledStart: true } },
  assignmentNote: true,
  linkCode: true,
  googleCreatedAt: true,
  sourceEventId: true,
  consultant: { select: { id: true, name: true } },
  scheduledBy: { select: { id: true, name: true, role: true } },
  property: { select: { photoUrl: true, title: true, neighborhood: true } },
  confirmStatus: true,
  followUpOn: true,
  followUpDoneAt: true,
  // negócio da visita: "ainda decidindo" que caiu ou fechou não é mais "decidindo"
  opportunity: { select: { status: true, stage: true } },
} satisfies Prisma.VisitSelect;

export type VisitListItem = Prisma.VisitGetPayload<{ select: typeof visitListSelect }> & { revisit?: Revisit | null; /** imóvel que o cliente alugou conosco (contrato assinado), se alugou */ rentedCode?: string | null; /** visita nova marcada no lugar desta (remarcada) */ rescheduledTo?: { start: Date; consultant: string | null } | null };

/** Imóvel que cada cliente alugou conosco (contrato assinado mais recente), para marcar as outras visitas dele. */
export async function rentedByClient(clientIds: (string | null)[]) {
  const ids = [...new Set(clientIds.filter((x): x is string => !!x))];
  if (!ids.length) return new Map<string, { code: string; signedAt: Date }>();
  const deals = await db.opportunity.findMany({ where: { clientId: { in: ids }, signedAt: { not: null } }, select: { clientId: true, signedAt: true, property: { select: { code: true } } }, orderBy: { signedAt: "desc" } });
  const m = new Map<string, { code: string; signedAt: Date }>();
  for (const d of deals) if (!m.has(d.clientId)) m.set(d.clientId, { code: d.property.code, signedAt: d.signedAt! });
  return m;
}

async function chargeStart() {
  const s = await getSettings();
  return startOfDayInTz(dateOnlyKey(s.resultsStartDate));
}

export async function listToday(actor: AuthzActor, now = new Date()) {
  const key = dayKey(now);
  const [visits, pendingCount, oldestPending] = await Promise.all([
    db.visit.findMany({
      where: { ...visitScope(actor), excluded: false, scheduledStart: { gte: startOfDayInTz(key), lt: endOfDayInTz(key) } },
      select: visitListSelect,
      orderBy: { scheduledStart: "asc" },
    }),
    db.visit.count({ where: await awaitingWhere(actor, now, startOfDayInTz(key)) }),
    db.visit.findFirst({ where: await awaitingWhere(actor, now, startOfDayInTz(key)), orderBy: { scheduledStart: "asc" }, select: { scheduledStart: true } }),
  ]);
  return { dayKey: key, visits: await withRevisits(visits, visitScope(actor)), previousPending: pendingCount, oldestPending: oldestPending?.scheduledStart ?? null };
}

async function awaitingWhere(actor: AuthzActor, now: Date, before?: Date): Promise<Prisma.VisitWhereInput> {
  return {
    ...visitScope(actor),
    excluded: false,
    status: "SCHEDULED",
    scheduledEnd: { lte: before && before < now ? before : now },
    scheduledStart: { gte: await chargeStart() },
  };
}

/**
 * Tela única da consultora: o que registrar, o que vem pela frente e o que já registrou.
 * Escopo sempre restrito à própria consultora.
 */
export async function listMine(actor: AuthzActor, now = new Date()) {
  const scope = { ...visitScope(actor), excluded: false };
  const today = dayKey(now);
  const [awaiting, upcoming, done] = await Promise.all([
    db.visit.findMany({ where: await awaitingWhere(actor, now), select: visitListSelect, orderBy: { scheduledStart: "asc" } }),
    db.visit.findMany({
      where: { ...scope, status: "SCHEDULED", scheduledEnd: { gt: now }, scheduledStart: { lt: endOfDayInTz(addDays(today, 1)) } },
      select: visitListSelect,
      orderBy: { scheduledStart: "asc" },
    }),
    db.visit.findMany({
      where: { ...scope, status: { not: "SCHEDULED" }, scheduledStart: { gte: startOfDayInTz(addDays(today, -6)) } },
      select: { ...visitListSelect, note: true },
      orderBy: { scheduledStart: "desc" },
      take: 30,
    }),
  ]);
  const [a, u, d] = await Promise.all([withRevisits(awaiting, visitScope(actor)), withRevisits(upcoming, visitScope(actor)), withRevisits(done, visitScope(actor))]);
  return { awaiting: a, upcoming: u, done: d, today };
}

/** Próxima visita aguardando resultado (a mais antiga), para encadear registros. */
export async function nextPending(actor: AuthzActor, excludeId: string, now = new Date()) {
  const where = { ...(await awaitingWhere(actor, now)), id: { not: excludeId }, consultantId: hasGlobalView(actor) ? { not: null } : actor.id };
  const [next, remaining] = await Promise.all([
    db.visit.findFirst({ where, orderBy: { scheduledStart: "asc" }, select: { id: true } }),
    db.visit.count({ where }),
  ]);
  return next ? { id: next.id, remaining } : null;
}

/** Pendências: resultados aguardando registro e dados/identificação a corrigir. */
export async function listPending(actor: AuthzActor, now = new Date()) {
  const awaiting = await db.visit.findMany({ where: await awaitingWhere(actor, now), select: visitListSelect, orderBy: { scheduledStart: "asc" } });
  const dataIssues = await db.visit.findMany({
    where: {
      ...visitScope(actor),
      excluded: false,
      status: { in: ["SCHEDULED", "DONE"] },
      OR: [{ clientName: null }, { propertyCode: null }, { phoneNormalized: null }],
      scheduledStart: { gte: new Date(now.getTime() - 60 * 86400_000) },
    },
    select: visitListSelect,
    orderBy: { scheduledStart: "desc" },
    take: 100,
  });
  return { awaiting: await withRevisits(awaiting, visitScope(actor)), dataIssues: await withRevisits(dataIssues, visitScope(actor)) };
}

export type HistoryFilter = {
  q?: string;
  from?: string;
  to?: string;
  status?: string;
  consultantId?: string;
  page?: number;
};

/** Filtro do histórico (também usado na exportação). Sempre inclui o escopo do usuário. */
/** Negócio que já saiu do "ainda decidindo": entrou numa etapa, caiu ou fechou. */
export const DECIDED_DEAL = { OR: [{ status: { in: ["LOST", "CLOSED_WON"] } }, { stage: { not: null } }] } satisfies Prisma.OpportunityWhereInput;

export function historyWhere(actor: AuthzActor, f: HistoryFilter): Prisma.VisitWhereInput {
  const where: Prisma.VisitWhereInput = { ...visitScope(actor) };
  const and: Prisma.VisitWhereInput[] = [];
  const q = f.q?.trim();
  if (q) {
    const digits = q.replace(/\D/g, "");
    const or: Prisma.VisitWhereInput[] = [
      { clientName: { contains: q, mode: "insensitive" } },
      { propertyCode: { contains: q, mode: "insensitive" } },
    ];
    if (digits.length >= 3) {
      or.push({ phoneNormalized: { contains: digits } }, { phoneRaw: { contains: q } });
    }
    and.push({ OR: or });
  }
  if (isDayKey(f.from)) and.push({ scheduledStart: { gte: startOfDayInTz(f.from) } });
  if (isDayKey(f.to)) and.push({ scheduledStart: { lt: endOfDayInTz(f.to) } });
  const statuses: VisitStatus[] = ["SCHEDULED", "DONE", "NO_SHOW", "CANCELED", "RESCHEDULED"];
  if (f.status && (statuses as string[]).includes(f.status)) and.push({ status: f.status as VisitStatus });
  if (f.status === "POSITIVE" || f.status === "NEGATIVE") and.push({ evaluation: f.status });
  // "ainda decidindo" só enquanto o negócio não andou: entrou numa etapa (negociação, análise…), caiu ou fechou = já decidiu
  if (f.status === "UNDECIDED") and.push({ evaluation: "UNDECIDED", NOT: { opportunity: { is: DECIDED_DEAL } } });
  if (f.consultantId && hasGlobalView(actor)) and.push({ consultantId: f.consultantId === "none" ? null : f.consultantId });
  // excluídas pela gestão (duplicada, não comercial) só aparecem no filtro delas
  and.push({ excluded: f.status === "EXCLUDED" });
  if (and.length) where.AND = and;
  return where;
}

export async function listHistory(actor: AuthzActor, f: HistoryFilter) {
  const where = historyWhere(actor, f);
  const take = 30;
  const page = Math.max(1, f.page ?? 1);
  const [items, total] = await Promise.all([
    db.visit.findMany({ where, select: visitListSelect, orderBy: { scheduledStart: "desc" }, skip: (page - 1) * take, take }),
    db.visit.count({ where }),
  ]);
  const rented = await rentedByClient(items.map((v) => v.clientId));
  // remarcada / não compareceu / cancelada que já tem a visita nova: para quando e com quem
  const gone = items.filter((v) => v.status !== "SCHEDULED" && v.status !== "DONE").map((v) => v.id);
  const next = gone.length ? await db.visit.findMany({ where: { rescheduledFromId: { in: gone }, companionOfId: null }, select: { rescheduledFromId: true, scheduledStart: true, consultant: { select: { name: true } } }, orderBy: { createdAt: "asc" } }) : [];
  const nextOf = new Map(next.map((n) => [n.rescheduledFromId!, { start: n.scheduledStart, consultant: n.consultant?.name ?? null }]));
  const withR = await withRevisits(items, visitScope(actor));
  return { items: withR.map((v) => ({ ...v, rentedCode: (v.clientId && rented.get(v.clientId)?.code) || null, rescheduledTo: nextOf.get(v.id) ?? null })), total, page, pages: Math.max(1, Math.ceil(total / take)) };
}

/** Detalhe com histórico; visitas relacionadas do cliente restritas ao escopo da usuária. */
export async function getVisitDetail(actor: AuthzActor, id: string, now = new Date()) {
  const visit = await db.visit.findUnique({
    where: { id },
    include: {
      consultant: { select: { id: true, name: true } },
      negativeReason: true,
      concludedBy: { select: { name: true } },
      client: { select: { id: true, name: true, identityStatus: true } },
      property: { select: { photoUrl: true, title: true } },
      opportunity: { include: { events: { orderBy: { createdAt: "desc" }, include: { author: { select: { name: true } } } }, responsible: { select: { name: true } }, lostReason: true } },
      history: { orderBy: { createdAt: "desc" }, include: { author: { select: { name: true } } } },
      sourceEvent: { select: { description: true, title: true, organizerEmail: true, attendees: true, attendeesOmitted: true, googleStatus: true } },
      scheduledBy: { select: { id: true, name: true, role: true } },
    },
  });
  if (!visit || !canViewVisit(actor, visit)) throw notFound();
  const [{ revisit }] = await withRevisits([visit], visitScope(actor));
  // o mesmo cliente: pelo cadastro; sem cadastro ligado, pelo telefone
  const sameClient = visit.clientId ? { clientId: visit.clientId } : visit.phoneNormalized ? { phoneNormalized: visit.phoneNormalized } : null;
  const relatedVisits = sameClient
    ? await db.visit.findMany({
        where: { ...visitScope(actor), ...sameClient, id: { not: visit.id }, excluded: false, swappedTo: null },
        select: { ...visitListSelect, note: true, negativeReason: { select: { label: true } } },
        orderBy: { scheduledStart: "desc" },
        take: 20,
      })
    : [];
  // contrato assinado do cliente (qualquer consultora): a visita negativa de outro imóvel não é "cliente perdido"
  const rentedIds = [visit.clientId, ...relatedVisits.map((r) => r.clientId)];
  const rentedMap = await rentedByClient(rentedIds);
  const rented = [...new Set(rentedIds.filter((x): x is string => !!x))].map((id) => rentedMap.get(id)).find(Boolean) ?? null;
  // mesmo evento com vários imóveis: as outras visitas do mesmo horário
  const groupId = visit.companionOfId ?? visit.id;
  const sameEvent = await db.visit.findMany({
    where: { excluded: false, id: { not: visit.id }, OR: [{ id: groupId }, { companionOfId: groupId }] },
    select: { id: true, propertyCode: true, status: true },
    orderBy: { createdAt: "asc" },
  });
  const settings = await getSettings();
  const charged = visit.scheduledStart >= startOfDayInTz(dateOnlyKey(settings.resultsStartDate));
  const awaiting = visit.status === "SCHEDULED" && visit.scheduledEnd <= now && charged && !visit.excluded;
  return { visit: { ...visit, revisit }, relatedVisits, rented, sameEvent, awaiting, charged, settings };
}

// ─────────────── Revisão (gestão) ───────────────

export async function reviewQueues() {
  const [assignment, conflicts, ambiguous, suggested, missing, pendingClients] = await Promise.all([
    db.visit.findMany({ where: { assignmentStatus: "NEEDS_REVIEW", excluded: false }, select: { ...visitListSelect, assignmentNote: true }, orderBy: { scheduledStart: "asc" } }),
    db.visit.findMany({ where: { syncConflict: { not: "NONE" } }, select: { ...visitListSelect, conflictDetail: true }, orderBy: { scheduledStart: "asc" } }),
    db.sourceEvent.findMany({
      where: { classification: "AMBIGUOUS", reviewDecision: null, googleStatus: { not: "cancelled" } },
      select: { id: true, title: true, startAt: true, endAt: true, attendees: true },
      orderBy: { startAt: "asc" },
      take: 200,
    }),
    db.visit.findMany({ where: { clientMatch: "SUGGESTED", excluded: false }, select: { ...visitListSelect, clientId: true, clientCandidates: true }, orderBy: { scheduledStart: "asc" } }),
    db.visit.findMany({
      where: { excluded: false, status: { in: ["SCHEDULED", "DONE"] }, OR: [{ clientName: null }, { propertyCode: null }] },
      select: visitListSelect,
      orderBy: { scheduledStart: "asc" },
      take: 200,
    }),
    db.client.count({ where: { identityStatus: "PENDING", mergedIntoId: null } }),
  ]);
  const candidateIds = [...new Set(suggested.flatMap((s) => s.clientCandidates))];
  const candidates = candidateIds.length
    ? await db.client.findMany({ where: { id: { in: candidateIds } }, select: { id: true, name: true, identityStatus: true } })
    : [];
  return { assignment, conflicts, ambiguous, suggested, candidates, missing, pendingClients };
}

// ─────────────── Painel ───────────────

export type DashboardFilter = { from?: string; to?: string; consultantId?: string; propertyCode?: string };

export function defaultPeriod(now = new Date()) {
  const today = dayKey(now);
  return { from: today.slice(0, 8) + "01", to: today };
}

/** Período e filtros já resolvidos (a página usa para buscar o funil em paralelo). */
export function dashboardFilter(actor: AuthzActor, f: DashboardFilter, now = new Date()) {
  const def = defaultPeriod(now);
  const from = isDayKey(f.from) ? f.from : def.from;
  const to = isDayKey(f.to) && f.to >= from ? f.to : def.to;
  const consultantId = hasGlobalView(actor) ? f.consultantId || null : actor.id;
  const propertyCode = f.propertyCode?.trim() || null;
  return { from, to, consultantId, propertyCode };
}

const METRIC_VISIT_SELECT = { id: true, status: true, evaluation: true, scheduledStart: true, scheduledEnd: true, consultantId: true, realizedById: true, propertyCode: true, clientId: true, clientMatch: true, negativeReasonId: true, excluded: true, swappedTo: true, companionOfId: true, cancelReasonId: true, clientName: true } as const;

export async function dashboard(actor: AuthzActor, f: DashboardFilter, now = new Date()) {
  const { from, to, consultantId, propertyCode } = dashboardFilter(actor, f, now);
  // período de um mês: os fechamentos seguem o mês comercial (ex.: outubro = 06/10 a 05/11)
  const month = wholeMonthOf(from, to);
  const closures = month ? await commercialRange(month) : { from, to, closed: false, closesOn: null };
  // período anterior de mesmo tamanho e 8 semanas (segunda a domingo) terminando na semana de `to`
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400_000) + 1;
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  const toDate = new Date(to + "T12:00:00Z");
  const weekEnd = addDays(to, (7 - toDate.getUTCDay()) % 7);
  const weeksStart = addDays(weekEnd, -8 * 7 + 1);

  // todas as leituras de uma vez (antes eram em sequência: cada uma esperava a anterior)
  const [settings, visitsRaw, oppsRaw, consultantUsers, prevVisitsRaw, weekVisitsRaw, reasons, users] = await Promise.all([
    getSettings(),
    db.visit.findMany({
      where: { ...visitScope(actor), scheduledStart: { gte: startOfDayInTz(from), lt: endOfDayInTz(to) } },
      select: { ...METRIC_VISIT_SELECT, client: { select: { identityStatus: true } } },
    }),
    // oportunidades relevantes: coorte, fechamentos e perdas no período, além das abertas
    db.opportunity.findMany({
      where: {
        ...opportunityScope(actor),
        OR: [
          { firstDoneVisitAt: { gte: startOfDayInTz(from), lt: endOfDayInTz(to) } },
          { closedAt: { gte: new Date(closures.from + "T00:00:00Z"), lte: new Date(closures.to + "T00:00:00Z") } },
          { closedAt: { gte: new Date(from + "T00:00:00Z"), lte: new Date(to + "T00:00:00Z") } },
          { lostAt: { gte: startOfDayInTz(from), lt: endOfDayInTz(to) } },
          { status: { in: ["FOLLOW_UP", "DOCS_REVIEW"] } },
        ],
      },
      include: { property: { select: { code: true } } },
    }),
    hasGlobalView(actor) ? db.user.findMany({ where: { role: "CONSULTANT" }, select: { id: true, name: true, active: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
    db.visit.findMany({ where: { ...visitScope(actor), scheduledStart: { gte: startOfDayInTz(prevFrom), lt: endOfDayInTz(prevTo) } }, select: METRIC_VISIT_SELECT }),
    db.visit.findMany({ where: { ...visitScope(actor), scheduledStart: { gte: startOfDayInTz(weeksStart), lt: endOfDayInTz(weekEnd) } }, select: METRIC_VISIT_SELECT }),
    db.reason.findMany({ orderBy: [{ kind: "asc" }, { sortOrder: "asc" }] }),
    db.user.findMany({ where: hasGlobalView(actor) ? {} : { id: actor.id }, select: { id: true, name: true, role: true, active: true } }),
  ]);

  const visits: MetricVisit[] = visitsRaw.map((v) => ({ ...v, clientIdentity: v.client?.identityStatus ?? null }));
  const opps: MetricOpportunity[] = oppsRaw.map((o) => ({ ...o, propertyCode: o.property.code }));
  const base = { from, to, now, resultsStartDate: dateOnlyKey(settings.resultsStartDate), propertyCode, closuresFrom: closures.from, closuresTo: closures.to };
  const metrics = computeMetrics(visits, opps, { ...base, consultantId });
  // visão da equipe (para comparação na visão individual) e métricas por consultora
  const team = consultantId ? computeMetrics(visits, opps, { ...base, consultantId: null }) : metrics;
  const perConsultant = consultantUsers
    .map((u) => ({ user: u, metrics: computeMetrics(visits, opps, { ...base, consultantId: u.id }) }))
    .filter((c) => c.user.active || c.metrics.totals.scheduled > 0);
  const previous = computeMetrics(
    prevVisitsRaw.map((v) => ({ ...v, clientIdentity: null })),
    [],
    { from: prevFrom, to: prevTo, now, resultsStartDate: dateOnlyKey(settings.resultsStartDate), consultantId, propertyCode },
  );
  const weekVisits = weekVisitsRaw.map((v) => ({ ...v, clientIdentity: null }));
  const weekly = Array.from({ length: 8 }, (_, i) => {
    const wFrom = addDays(weeksStart, i * 7);
    const wTo = addDays(wFrom, 6);
    const wm = computeMetrics(weekVisits, [], { ...base, from: wFrom, to: wTo, consultantId });
    return { from: wFrom, to: wTo, scheduled: wm.totals.scheduled, done: wm.totals.done, positive: wm.evaluations.positive, positiveRate: wm.positiveRate, coverage: wm.coverage, awaiting: wm.totals.awaiting, future: wFrom > dayKey(now) };
  });
  return { from, to, consultantId, propertyCode, closures, month, metrics, team, perConsultant, weekly, previous: { from: prevFrom, to: prevTo, totals: previous.totals, positiveRate: previous.positiveRate }, reasons, users, settings };
}

// ─────────────── Oportunidades e clientes ───────────────

export async function listOpportunities(actor: AuthzActor, f: { status?: string; consultantId?: string; q?: string; signedFrom?: string; signedTo?: string }) {
  const where: Prisma.OpportunityWhereInput = { ...opportunityScope(actor) };
  // contratos assinados num período: a mesma conta dos "Fechamentos" do painel (data do fechamento e a consultora
  // registrada no fechamento), em qualquer etapa depois da assinatura (assinado ou posse)
  const signed = isDayKey(f.signedFrom) || isDayKey(f.signedTo);
  if (signed) {
    where.status = "CLOSED_WON";
    where.closedAt = { ...(isDayKey(f.signedFrom) ? { gte: new Date(`${f.signedFrom}T00:00:00Z`) } : {}), ...(isDayKey(f.signedTo) ? { lte: new Date(`${f.signedTo}T00:00:00Z`) } : {}) };
    if (f.status === "SIGNED" || f.status === "POSSESSION") where.stage = f.status;
  } else if (f.status === "ANY") {
    // todas as situações (busca por nome)
  } else if (f.status === "ALL") {
    // quadro: todas as abertas + encerradas nos últimos 30 dias
    where.OR = [{ status: { in: ["FOLLOW_UP", "DOCS_REVIEW"] } }, { updatedAt: { gte: new Date(Date.now() - 30 * 86400_000) } }];
  } else if (f.status === "OPEN" || !f.status) where.status = { in: ["FOLLOW_UP", "DOCS_REVIEW"] };
  else if (["FOLLOW_UP", "DOCS_REVIEW", "CLOSED_WON", "LOST"].includes(f.status)) where.status = f.status as never;
  else if (f.status === "FOLLOW") Object.assign(where, { stage: null, status: { in: ["FOLLOW_UP", "DOCS_REVIEW"] } });
  else if ((DEAL_STAGES as readonly string[]).includes(f.status)) Object.assign(where, { stage: f.status, status: { not: "LOST" } });
  if (f.consultantId && hasGlobalView(actor)) Object.assign(where, signed ? { closedResponsibleId: f.consultantId } : { responsibleId: f.consultantId });
  if (f.q?.trim()) where.AND = [{ OR: [{ client: { name: { contains: f.q.trim(), mode: "insensitive" } } }, { property: { code: { contains: f.q.trim() } } }] }];
  return db.opportunity.findMany({
    where,
    include: {
      client: { select: { id: true, name: true, identityStatus: true } },
      property: { select: { code: true } },
      responsible: { select: { id: true, name: true } },
      _count: { select: { visits: true } },
      events: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
      visits: { orderBy: { scheduledStart: "desc" }, take: 1, select: { scheduledStart: true } },
    },
    orderBy: signed ? { closedAt: "asc" } : { updatedAt: "desc" },
    take: 300,
  });
}

export async function getOpportunity(actor: AuthzActor, id: string) {
  const opp = await db.opportunity.findFirst({
    where: { id, ...opportunityScope(actor) },
    include: {
      client: { select: { id: true, name: true, identityStatus: true } },
      property: true,
      responsible: { select: { id: true, name: true } },
      closedResponsible: { select: { name: true } },
      lostReason: true,
      events: { orderBy: { createdAt: "desc" }, include: { author: { select: { name: true } } } },
      visits: { where: visitScope(actor), select: visitListSelect, orderBy: { scheduledStart: "asc" } },
    },
  });
  if (!opp) throw notFound();
  return { ...opp, visits: await withRevisits(opp.visits, visitScope(actor)) };
}

export async function listClients(f: { q?: string; identity?: string }) {
  const where: Prisma.ClientWhereInput = { mergedIntoId: null };
  if (f.identity === "PENDING" || f.identity === "CONFIRMED") where.identityStatus = f.identity;
  const q = f.q?.trim();
  if (q) {
    const digits = q.replace(/\D/g, "");
    where.OR = [{ name: { contains: q, mode: "insensitive" } }, ...(digits.length >= 3 ? [{ phones: { some: { normalized: { contains: digits } } } }] : [])];
  }
  return db.client.findMany({
    where,
    include: { phones: true, _count: { select: { visits: true, opportunities: true } } },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
}
