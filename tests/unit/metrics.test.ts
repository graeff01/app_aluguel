import { describe, expect, it } from "vitest";
import { computeMetrics, formatRate, type MetricOpportunity, type MetricVisit } from "@/lib/metrics";

// Conjunto conhecido (critério 10). Horários em UTC; São Paulo = UTC−3.
const T = (iso: string) => new Date(iso);
let n = 0;
function v(p: Partial<MetricVisit> & { start: string }): MetricVisit {
  const start = T(p.start);
  return {
    id: `v${++n}`,
    status: "SCHEDULED",
    evaluation: null,
    scheduledStart: start,
    scheduledEnd: new Date(start.getTime() + 3600_000),
    consultantId: "A",
    realizedById: null,
    propertyCode: "100",
    clientId: null,
    clientIdentity: null,
    clientMatch: null,
    negativeReasonId: null,
    excluded: false,
    ...p,
  };
}
const now = T("2026-10-20T15:00:00Z");
const params = { from: "2026-10-01", to: "2026-10-31", now, resultsStartDate: "2026-10-01" };

const visits: MetricVisit[] = [
  v({ start: "2026-10-05T13:00:00Z", status: "DONE", evaluation: "POSITIVE", realizedById: "A", clientId: "c1", clientIdentity: "CONFIRMED" }),
  v({ start: "2026-10-06T13:00:00Z", status: "DONE", evaluation: "POSITIVE", realizedById: "A", clientId: "c1", clientIdentity: "CONFIRMED" }),
  v({ start: "2026-10-07T13:00:00Z", status: "DONE", evaluation: "NEGATIVE", negativeReasonId: "preco", realizedById: "B", consultantId: "B", clientId: "c2", clientIdentity: "PENDING", propertyCode: "200" }),
  v({ start: "2026-10-08T13:00:00Z", status: "DONE", evaluation: "UNDECIDED", realizedById: "A", clientId: "c3", clientIdentity: "CONFIRMED", clientMatch: "SUGGESTED" }),
  v({ start: "2026-10-09T13:00:00Z", status: "NO_SHOW" }),
  v({ start: "2026-10-10T13:00:00Z", status: "CANCELED" }),
  v({ start: "2026-10-11T13:00:00Z", status: "RESCHEDULED" }),
  v({ start: "2026-10-12T13:00:00Z" }), // pendente > 24h
  v({ start: "2026-10-20T12:00:00Z" }), // terminou 13:00, pendente < 24h
  v({ start: "2026-10-25T13:00:00Z" }), // futura
  v({ start: "2026-09-30T13:00:00Z", status: "DONE", evaluation: "POSITIVE" }), // fora do período
  v({ start: "2026-10-13T13:00:00Z", excluded: true, status: "DONE", evaluation: "NEGATIVE", negativeReasonId: "preco" }),
  // 01/11 00:30 em SP = 31/10 ... cuidado com fuso: 2026-11-01T02:30Z = 31/10 23:30 em SP → dentro do período
  v({ start: "2026-11-01T02:30:00Z", status: "CANCELED" }),
];

const opp = (p: Partial<MetricOpportunity> & { first: string }): MetricOpportunity => ({
  id: `o${++n}`,
  status: "FOLLOW_UP",
  firstDoneVisitAt: T(p.first),
  closedAt: null,
  closedResponsibleId: null,
  responsibleId: "A",
  propertyCode: "100",
  lostAt: null,
  lostOrigin: null,
  lostReasonId: null,
  ...p,
});
const opps: MetricOpportunity[] = [
  opp({ first: "2026-10-05T13:00:00Z", status: "CLOSED_WON", closedAt: T("2026-11-03T00:00:00Z"), closedResponsibleId: "A" }), // coorte out, fechou em nov
  opp({ first: "2026-10-07T13:00:00Z", status: "LOST", lostOrigin: "VISIT_NEGATIVE", lostReasonId: "preco", lostAt: T("2026-10-07T14:00:00Z") }),
  opp({ first: "2026-10-08T13:00:00Z", status: "DOCS_REVIEW" }),
  opp({ first: "2026-09-10T13:00:00Z", status: "CLOSED_WON", closedAt: T("2026-10-15T00:00:00Z"), closedResponsibleId: "B" }), // fechou em out, coorte de set
  opp({ first: "2026-10-09T13:00:00Z", status: "LOST", lostOrigin: "LATER", lostReasonId: "desistiu", lostAt: T("2026-10-18T12:00:00Z") }),
];

describe("métricas (critério 10)", () => {
  const m = computeMetrics(visits, opps, params);

  it("conta situações separadamente e exclui visitas excluídas", () => {
    expect(m.totals).toMatchObject({ scheduled: 11, done: 4, noShow: 1, canceled: 2, rescheduled: 1, awaiting: 2, awaitingOver24h: 1, upcoming: 1 });
  });
  it("taxa de positivas = positivas / realizadas avaliadas", () => {
    expect(m.positiveRate).toEqual({ num: 2, den: 4, value: 0.5 });
  });
  it("não comparecimento = não compareceu / (realizadas + não compareceu)", () => {
    expect(m.noShowRate).toEqual({ num: 1, den: 5, value: 0.2 });
  });
  it("cobertura considera remarcadas como conclusão e mostra contagem à parte", () => {
    // encerradas elegíveis: 4 realizadas + no-show + 1 cancelada + remarcada + 2 pendentes = 9
    // (a cancelada de 31/10 ainda não terminou em 20/10, então fica fora do denominador)
    expect(m.coverage).toMatchObject({ num: 7, den: 9, rescheduled: 1 });
  });
  it("clientes distintos confirmados x identificação pendente", () => {
    expect(m.clients).toEqual({ confirmed: 1, pending: 2, withoutClient: 0 });
  });
  it("motivos de negativa separados de perdas posteriores", () => {
    expect(m.negativeReasons).toEqual([{ reasonId: "preco", count: 1, share: { num: 1, den: 1, value: 1 } }]);
    expect(m.lostReasons.map((r) => r.reasonId)).toEqual(["desistiu"]);
  });
  it("fechamentos pela data de fechamento, uma vez por oportunidade", () => {
    expect(m.closures.count).toBe(1);
  });
  it("coorte: fechadas até hoje / oportunidades com 1ª visita no período; mostra abertas", () => {
    // coorte out: 4 oportunidades; a fechada em 03/11 ainda não conta em 20/10
    expect(m.cohort).toMatchObject({ num: 0, den: 4, open: 1, lost: 2 });
    const later = computeMetrics(visits, opps, { ...params, now: T("2026-11-10T12:00:00Z") });
    expect(later.cohort).toMatchObject({ num: 1, den: 4 });
  });
  it("filtro por consultora usa quem realizou; fechamento usa responsável no fechamento", () => {
    const b = computeMetrics(visits, opps, { ...params, consultantId: "B" });
    expect(b.totals.done).toBe(1);
    expect(b.closures.count).toBe(1);
  });
  it("denominador zero → Sem base (não 0%)", () => {
    const empty = computeMetrics([], [], params);
    expect(empty.positiveRate.value).toBeNull();
    expect(formatRate(empty.positiveRate)).toBe("Sem base");
    expect(formatRate(empty.cohort)).toBe("Sem base");
  });
  it("agrupa por imóvel com volume junto da taxa", () => {
    const p200 = m.byProperty.find((r) => r.key === "200")!;
    expect(p200).toMatchObject({ total: 1, done: 1, negative: 1 });
    expect(p200.positiveRate.value).toBe(0);
  });
});

describe("por dia da semana", () => {
  it("conta agendadas, realizadas, positivas, canceladas e não compareceu por dia (seg a dom, horário de Brasília)", () => {
    const m = computeMetrics(visits, [], params);
    // 05/10 seg, 06 ter, 07 qua, 08 qui, 09 sex, 10 sáb, 11 dom, 12 seg, 20 ter, 25 dom
    expect(m.byWeekday.map((d) => d.scheduled)).toEqual([2, 2, 1, 1, 1, 2, 2]); // sábado: 10/10 e 31/10 às 23h30 (01/11 em UTC)
    expect(m.byWeekday[0]).toMatchObject({ done: 1, positive: 1 });
    expect(m.byWeekday[4].noShow).toBe(1);
    expect(m.byWeekday[5].canceled).toBe(2);
    // 23h de domingo em Brasília (02h de segunda em UTC) conta no domingo
    expect(computeMetrics([v({ start: "2026-10-26T02:00:00Z", status: "CANCELED" })], [], { ...params, to: "2026-10-31" }).byWeekday[6].canceled).toBe(1);
  });
});

describe("funil como o DW", () => {
  it("visitas por imóvel, visitantes por pessoa e contratos assinados nas datas do período", () => {
    const xs = [
      v({ start: "2026-10-05T13:00:00Z", status: "DONE", clientId: "p1", propertyCode: "1" }),
      v({ start: "2026-10-05T13:30:00Z", status: "DONE", clientId: "p1", propertyCode: "2" }),
      v({ start: "2026-10-05T14:00:00Z", status: "DONE", clientId: "p1", propertyCode: "3" }),
      v({ start: "2026-10-06T13:00:00Z", status: "DONE", clientId: "p2" }),
      v({ start: "2026-10-07T13:00:00Z", status: "DONE" }), // sem ficha: conta como 1 pessoa
      v({ start: "2026-10-08T13:00:00Z", status: "CANCELED", clientId: "p3" }),
    ];
    const os = [
      opp({ first: "2026-09-20T13:00:00Z", status: "CLOSED_WON", closedAt: T("2026-10-02T00:00:00Z"), closedResponsibleId: "A" }),
      opp({ first: "2026-10-05T13:00:00Z", status: "CLOSED_WON", closedAt: T("2026-11-03T00:00:00Z"), closedResponsibleId: "A" }), // fora (novembro)
    ];
    const m = computeMetrics(xs, os, { ...params, closuresFrom: "2026-10-06", closuresTo: "2026-11-05" });
    expect(m.dw).toEqual({ visits: 5, visitors: 3, contracts: 1 });
    expect(m.closures.count).toBe(1); // o painel segue o mês comercial; o funil DW, o calendário
  });
});

describe("por lead (cliente)", () => {
  it("agrupa imóveis do mesmo cliente; visitou 1 = visitou; troca de imóvel não conta", () => {
    const main = v({ start: "2026-10-05T13:00:00Z", status: "CANCELED", clientId: "x1", clientName: "Ana" });
    const xs = [
      v({ start: "2026-10-05T13:00:00Z", status: "DONE", clientId: "p1" }),
      v({ start: "2026-10-05T13:30:00Z", status: "CANCELED", clientId: "p1" }),
      v({ start: "2026-10-05T14:00:00Z", status: "CANCELED", clientId: "p1" }),
      main,
      v({ start: "2026-10-05T13:00:00Z", status: "CANCELED", clientId: "x1", cancelReasonId: "desistiu" }),
      v({ start: "2026-10-06T13:00:00Z", status: "NO_SHOW" }),
      v({ start: "2026-10-06T13:00:00Z", status: "CANCELED", companionOfId: "solo" }),
      v({ id: "solo", start: "2026-10-06T13:00:00Z", status: "CANCELED", swappedTo: "999" }), // troca: fora da conta
      v({ start: "2026-10-07T13:00:00Z", status: "RESCHEDULED", clientId: "r1" }),
    ];
    const l = computeMetrics(xs, [], params).leads;
    expect({ total: l.total, visited: l.visited, canceled: l.canceled, noShow: l.noShow, rescheduled: l.rescheduled }).toEqual({ total: 5, visited: 1, canceled: 2, noShow: 1, rescheduled: 1 });
    const ana = l.lost.find((x) => x.clientId === "x1")!;
    expect(ana).toMatchObject({ name: "Ana", visits: 2, reasonId: "desistiu", outcome: "CANCELED" });
  });
});
