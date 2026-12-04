// Regras de negócio com Postgres real (dados sintéticos).
import type { AuthzActor } from "@/lib/authz";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { assignVisit, concludeVisit, correctVisitData, createManualVisit, setVisitExcluded } from "@/server/visits";
import { linkVisitToClient, mergeClients } from "@/server/clients";
import { updateOpportunity } from "@/server/opportunities";
import { getVisitDetail, listHistory, listMine, listOpportunities, listPending, listToday } from "@/server/queries";
import { makeUsers, reason, resetDb, leaseInfo } from "../helpers/db";

const NOW = new Date("2026-10-06T18:00:00Z");
let u: Awaited<ReturnType<typeof makeUsers>>;
let seq = 0;
const rid = () => `req-${Date.now()}-${++seq}`;

async function manual(actor: AuthzActor, p: { name?: string; phone?: string; code?: string; start?: string; consultantId?: string } = {}) {
  return createManualVisit(actor, {
    requestId: rid(),
    scheduledStart: p.start ?? "2026-10-06T10:00",
    durationMinutes: 60,
    clientName: p.name ?? "Cliente Sintético",
    phoneRaw: p.phone ?? "(51) 99876-5432",
    propertyCode: p.code ?? "0101",
    consultantId: p.consultantId,
  });
}

beforeEach(async () => {
  await resetDb();
  u = await makeUsers();
});

describe("autorização (critério 6)", () => {
  it("consultora não lê nem altera visita de outra, inclusive por ID direto", async () => {
    const vb = await manual(u.b);
    await expect(getVisitDetail(u.a, vb.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      concludeVisit(u.a, vb.id, { requestId: rid(), expectedVersion: 1, status: "NO_SHOW", note: "tentativa" }, NOW),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(correctVisitData(u.a, vb.id, { expectedVersion: 1, clientName: "X" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(assignVisit(u.a, vb.id, u.a.id, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
    const histA = await listHistory(u.a, {});
    expect(histA.items.map((v) => v.id)).not.toContain(vb.id);
  });

  it("cliente compartilhado não revela visitas de outra consultora", async () => {
    const va = await manual(u.a, { name: "Pessoa Comum", phone: "(51) 99111-2222" });
    const vb = await manual(u.b, { name: "Pessoa Comum", phone: "(51) 99111-2222" });
    expect(va.clientId).toBe(vb.clientId); // mesmo cliente confirmado por telefone
    const detail = await getVisitDetail(u.a, va.id, NOW);
    expect(detail.relatedVisits.map((v) => v.id)).not.toContain(vb.id);
    const search = await listHistory(u.a, { q: "99111" });
    expect(search.items.map((v) => v.id)).toEqual([va.id]);
  });

  it("gestora e admin veem tudo", async () => {
    const va = await manual(u.a);
    const vb = await manual(u.b);
    for (const actor of [u.manager, u.admin]) {
      const h = await listHistory(actor, {});
      expect(h.items.map((v) => v.id).sort()).toEqual([va.id, vb.id].sort());
      await expect(getVisitDetail(actor, vb.id, NOW)).resolves.toBeTruthy();
    }
  });

  it("consultora não cria visita em nome de outra", async () => {
    const v = await manual(u.a, { consultantId: u.b.id });
    expect(v.consultantId).toBe(u.a.id);
  });
});

describe("conclusão (critérios 7 e 8)", () => {
  it("rejeita observação vazia ou só com espaços, no servidor", async () => {
    const v = await manual(u.a);
    for (const note of ["", "   ", "\n\t "]) {
      await expect(concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note }, NOW)).rejects.toMatchObject({ code: "VALIDATION" });
    }
    await expect(concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "x".repeat(2001) }, NOW)).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await db.visit.findUniqueOrThrow({ where: { id: v.id } })).status).toBe("SCHEDULED");
  });

  it("negativa exige motivo; realizada exige nome e código", async () => {
    const v = await manual(u.a);
    await expect(concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "NEGATIVE", note: "não gostou" }, NOW)).rejects.toMatchObject({ code: "VALIDATION" });
    const google = await db.visit.create({
      data: { origin: "GOOGLE", scheduledStart: new Date("2026-10-06T12:00:00Z"), scheduledEnd: new Date("2026-10-06T13:00:00Z"), consultantId: u.a.id, assignmentStatus: "AUTO", clientName: null, propertyCode: null },
    });
    await expect(concludeVisit(u.a, google.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "ok" }, NOW)).rejects.toMatchObject({ code: "MISSING_DATA" });
    // não compareceu não exige nome/código
    await expect(concludeVisit(u.a, google.id, { requestId: rid(), expectedVersion: 1, status: "NO_SHOW", note: "não veio" }, NOW)).resolves.toBeTruthy();
  });

  it("telefone inválido não impede registrar o resultado", async () => {
    const v = await manual(u.a, { phone: "9999-1234" });
    expect(v.phoneNormalized).toBeNull();
    const r = await concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "UNDECIDED", note: "pensando" }, NOW);
    expect(r.visit.status).toBe("DONE");
  });

  it("passagem do horário não marca visita como realizada", async () => {
    const v = await manual(u.a, { start: "2026-10-01T09:00" });
    const pending = await listPending(u.a, NOW);
    expect(pending.awaiting.map((x) => x.id)).toContain(v.id);
    expect((await db.visit.findUniqueOrThrow({ where: { id: v.id } })).status).toBe("SCHEDULED");
  });

  it("duplo clique / retry com mesmo requestId não duplica avaliação", async () => {
    const v = await manual(u.a);
    const input = { requestId: "same-request-123", expectedVersion: 1, status: "DONE" as const, evaluation: "POSITIVE" as const, note: "Gostou" };
    const results = await Promise.allSettled([concludeVisit(u.a, v.id, input, NOW), concludeVisit(u.a, v.id, input, NOW), concludeVisit(u.a, v.id, input, NOW)]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await db.visitOutcomeHistory.count({ where: { visitId: v.id } })).toBe(1);
    expect(await db.opportunity.count()).toBe(1);
  });

  it("edição simultânea com versão antiga é recusada (sem perda silenciosa)", async () => {
    const v = await manual(u.a);
    await concludeVisit(u.manager, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "Gestora registrou" }, NOW);
    await expect(
      concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "NEGATIVE", negativeReasonId: (await reason("Localização")).id, note: "Consultora" }, NOW),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db.visit.findUniqueOrThrow({ where: { id: v.id } })).note).toBe("Gestora registrou");
  });

  it("cadastro manual repetido com mesma chave não duplica", async () => {
    const input = { requestId: "manual-same-1", scheduledStart: "2026-10-06T10:00", clientName: "Fulano", phoneRaw: "", propertyCode: "1" };
    const [a, b] = await Promise.all([createManualVisit(u.a, input), createManualVisit(u.a, input).catch(() => null)]);
    expect(await db.visit.count()).toBe(1);
    expect(a.id).toBeTruthy();
    void b;
  });
});

describe("oportunidades e clientes (critério 9)", () => {
  it("várias visitas do mesmo cliente ao mesmo imóvel formam uma oportunidade e um fechamento", async () => {
    const v1 = await manual(u.a, { start: "2026-10-01T10:00" });
    const v2 = await manual(u.a, { start: "2026-10-03T10:00" });
    await concludeVisit(u.a, v1.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "UNDECIDED", note: "1ª" }, NOW);
    await concludeVisit(u.a, v2.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "2ª" }, NOW);
    const opps = await db.opportunity.findMany();
    expect(opps).toHaveLength(1);
    expect(opps[0].firstDoneVisitAt.toISOString()).toBe(v1.scheduledStart.toISOString());
    await updateOpportunity(u.a, opps[0].id, { expectedVersion: opps[0].version, toStatus: "CLOSED_WON", closedAt: "2026-10-05", ...(await leaseInfo()) });
    expect(await db.opportunity.count({ where: { status: "CLOSED_WON" } })).toBe(1);

    // nova visita depois do fechamento abre novo ciclo explícito
    const v3 = await manual(u.a, { start: "2026-10-06T10:00" });
    await concludeVisit(u.a, v3.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "3ª" }, NOW);
    const all = await db.opportunity.findMany({ orderBy: { cycle: "asc" } });
    expect(all.map((o) => [o.cycle, o.status])).toEqual([[1, "CLOSED_WON"], [2, "FOLLOW_UP"]]);
  });

  it("cliente com vários imóveis tem oportunidades separadas", async () => {
    const v1 = await manual(u.a, { code: "A1" });
    const v2 = await manual(u.a, { code: "B2" });
    expect(v1.clientId).toBe(v2.clientId);
    await concludeVisit(u.a, v1.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "a" }, NOW);
    await concludeVisit(u.a, v2.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "b" }, NOW);
    expect(await db.opportunity.count()).toBe(2);
  });

  it("negativa encerra como perdida (origem visita); fechamento exige data; perda posterior exige motivo e observação", async () => {
    const v = await manual(u.a);
    await concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "NEGATIVE", negativeReasonId: (await reason("Preço/custo total")).id, note: "caro" }, NOW);
    const lost = await db.opportunity.findFirstOrThrow();
    expect(lost).toMatchObject({ status: "LOST", lostOrigin: "VISIT_NEGATIVE" });

    const v2 = await manual(u.a, { code: "X9" });
    await concludeVisit(u.a, v2.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "ok" }, NOW);
    const o = await db.opportunity.findFirstOrThrow({ where: { status: "FOLLOW_UP" } });
    await expect(updateOpportunity(u.a, o.id, { expectedVersion: o.version, toStatus: "CLOSED_WON" })).rejects.toBeTruthy();
    await expect(updateOpportunity(u.a, o.id, { expectedVersion: o.version, toStatus: "LOST", lostReasonId: (await reason("Desistiu da locação", "OPPORTUNITY_LOST")).id })).rejects.toBeTruthy();
    await updateOpportunity(u.a, o.id, { expectedVersion: o.version, toStatus: "LOST", lostReasonId: (await reason("Desistiu da locação", "OPPORTUNITY_LOST")).id, note: "desistiu" });
    const after = await db.opportunity.findUniqueOrThrow({ where: { id: o.id } });
    expect(after.lostOrigin).toBe("LATER");
    expect(await db.opportunityEvent.count({ where: { opportunityId: o.id } })).toBe(2);
  });

  it("consultora não altera oportunidade de outra; gestora sim", async () => {
    const v = await manual(u.b);
    await concludeVisit(u.b, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "ok" }, NOW);
    const o = await db.opportunity.findFirstOrThrow();
    await expect(updateOpportunity(u.a, o.id, { expectedVersion: o.version, toStatus: "DOCS_REVIEW" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await updateOpportunity(u.manager, o.id, { expectedVersion: o.version, toStatus: "DOCS_REVIEW" });
  });

  it("telefone compartilhado com nome incompatível não funde pessoas automaticamente", async () => {
    const v1 = await manual(u.a, { name: "Ana Souza", phone: "(51) 99555-0000" });
    const v2 = await manual(u.a, { name: "Bruno Lima", phone: "(51) 99555-0000" });
    expect(v1.clientId).not.toBe(v2.clientId);
    expect(v2.clientMatch).toBe("SUGGESTED");
    expect(v2.clientCandidates).toEqual([v1.clientId]);
    const c2 = await db.client.findUniqueOrThrow({ where: { id: v2.clientId! } });
    expect(c2.identityStatus).toBe("PENDING");
  });

  it("sem telefone não une pelo nome", async () => {
    const v1 = await manual(u.a, { name: "Carla Dias", phone: "" });
    const v2 = await manual(u.a, { name: "Carla Dias", phone: "" });
    expect(v1.clientId).not.toBe(v2.clientId);
    expect(v1.clientMatch).toBe("NO_PHONE");
  });

  it("gestora une cadastros em transação, sem multiplicar oportunidades", async () => {
    const v1 = await manual(u.a, { name: "Dora", phone: "" });
    const v2 = await manual(u.a, { name: "Dora", phone: "(51) 99777-1111" });
    await concludeVisit(u.a, v1.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "a" }, NOW);
    await concludeVisit(u.a, v2.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "b" }, NOW);
    expect(await db.opportunity.count()).toBe(2);
    await expect(mergeClients(u.a, v1.clientId!, v2.clientId!)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await mergeClients(u.manager, v1.clientId!, v2.clientId!);
    expect(await db.opportunity.count()).toBe(1);
    const opp = await db.opportunity.findFirstOrThrow({ include: { visits: true } });
    expect(opp.visits).toHaveLength(2);
    expect(await db.auditLog.count({ where: { action: "client.merged" } })).toBe(1);
  });

  it("vincular visita a cliente existente move a oportunidade", async () => {
    const v1 = await manual(u.a, { name: "Eva", phone: "(51) 99888-1111" });
    const v2 = await manual(u.a, { name: "Eva Prado", phone: "" });
    await concludeVisit(u.a, v2.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "b" }, NOW);
    await linkVisitToClient(u.manager, v2.id, v1.clientId!);
    const moved = await db.visit.findUniqueOrThrow({ where: { id: v2.id }, include: { opportunity: true } });
    expect(moved.clientId).toBe(v1.clientId);
    expect(moved.opportunity?.clientId).toBe(v1.clientId);
    expect(await db.client.count({ where: { id: v2.clientId! } })).toBe(0); // cadastro órfão removido
  });

  it("correção de resultado de negativa para positiva reabre a oportunidade (sem duplicar)", async () => {
    const v = await manual(u.a);
    const r1 = await concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "NEGATIVE", negativeReasonId: (await reason("Outro")).id, note: "x" }, NOW);
    await concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: r1.visit.version, status: "DONE", evaluation: "POSITIVE", note: "corrigido" }, NOW);
    const opps = await db.opportunity.findMany();
    expect(opps).toHaveLength(1);
    expect(opps[0].status).toBe("FOLLOW_UP");
    expect(await db.visitOutcomeHistory.count({ where: { visitId: v.id } })).toBe(2);
  });

  it("visita excluída sai das oportunidades", async () => {
    const v = await manual(u.a);
    await concludeVisit(u.a, v.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "x" }, NOW);
    await setVisitExcluded(u.manager, v.id, true, "não era visita comercial");
    expect(await db.opportunity.count()).toBe(0);
  });

  it("hoje lista visitas do dia no fuso de São Paulo", async () => {
    await manual(u.a, { start: "2026-10-06T21:30" }); // 00:30 UTC do dia 07
    const today = await listToday(u.a, NOW);
    expect(today.visits).toHaveLength(1);
  });
});

describe("revisita e quem agendou", () => {
  it("visita marcada pela consultora após visita realizada aparece como revisita agendada por ela", async () => {
    // 1ª visita: veio da agenda central (sem quem agendou)
    const first = await manual(u.a, { start: "2026-10-05T10:00", code: "0101" });
    await db.visit.update({ where: { id: first.id }, data: { origin: "GOOGLE", scheduledById: null } });
    await concludeVisit(u.a, first.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "UNDECIDED", note: "quer ver outros" }, NOW);

    // 2ª visita: a consultora agenda no app
    const second = await manual(u.a, { start: "2026-10-06T16:00", code: "0202" });
    expect(second.scheduledById).toBe(u.a.id);

    const detail = await getVisitDetail(u.a, second.id, NOW);
    expect(detail.visit.scheduledBy).toMatchObject({ id: u.a.id, role: "CONSULTANT" });
    expect(detail.visit.revisit).toMatchObject({ previous: 1, sameProperty: false });

    const firstDetail = await getVisitDetail(u.a, first.id, NOW);
    expect(firstDetail.visit.revisit).toBeNull();
    expect(firstDetail.visit.scheduledBy).toBeNull();

    const today = await listToday(u.a, NOW);
    expect(today.visits.find((v) => v.id === second.id)?.revisit?.previous).toBe(1);
  });

  it("cliente compartilhado: revisita da consultora só considera as visitas dela; gestão vê a equipe", async () => {
    const withB = await manual(u.b, { name: "Cliente Comum", phone: "(51) 99222-3333", start: "2026-10-01T10:00", code: "X1" });
    await concludeVisit(u.b, withB.id, { requestId: rid(), expectedVersion: 1, status: "DONE", evaluation: "POSITIVE", note: "visita com a B" }, NOW);
    const withA = await manual(u.a, { name: "Cliente Comum", phone: "(51) 99222-3333", start: "2026-10-05T10:00", code: "X2" });
    expect(withA.clientId).toBe(withB.clientId);
    // a consultora A não pode descobrir a visita feita com a B
    expect((await getVisitDetail(u.a, withA.id, NOW)).visit.revisit).toBeNull();
    expect((await listMine(u.a, NOW)).awaiting.find((v) => v.id === withA.id)?.revisit ?? null).toBeNull();
    // a gestão vê a revisita
    expect((await getVisitDetail(u.manager, withA.id, NOW)).visit.revisit).toMatchObject({ previous: 1 });
  });

  it("visita anterior não realizada não conta como revisita", async () => {
    const first = await manual(u.a, { start: "2026-10-05T10:00" });
    await concludeVisit(u.a, first.id, { requestId: rid(), expectedVersion: 1, status: "NO_SHOW", note: "não veio" }, NOW);
    const second = await manual(u.a, { start: "2026-10-06T16:00" });
    expect((await getVisitDetail(u.a, second.id, NOW)).visit.revisit).toBeNull();
  });
});

describe("histórico único do cliente", () => {
  it("visita negativa mostra que o cliente alugou outro imóvel; o Histórico marca as visitas dele", async () => {
    const client = await db.client.create({ data: { name: "Gabriela Teste" } });
    const at = (iso: string) => ({ scheduledStart: new Date(iso), scheduledEnd: new Date(new Date(iso).getTime() + 3600_000) });
    const base = { origin: "MANUAL" as const, assignmentStatus: "MANUAL" as const, clientId: client.id, clientName: "Gabriela", phoneNormalized: "+5551998761234", consultantId: u.a.id, status: "DONE" as const };
    const liked = await db.visit.create({ data: { ...base, ...at("2026-10-01T14:00:00Z"), propertyCode: "851787", evaluation: "POSITIVE", note: "gostou", concludedAt: NOW } });
    const neg = await db.visit.create({ data: { ...base, ...at("2026-10-01T15:00:00Z"), propertyCode: "999111", evaluation: "UNDECIDED", note: "achou pequeno", concludedAt: NOW } });
    // sem cadastro ligado, mas com o mesmo telefone: entra no histórico
    const loose = await db.visit.create({ data: { ...base, ...at("2026-09-20T15:00:00Z"), clientId: null, propertyCode: "777222", status: "SCHEDULED" } });
    await db.visit.update({ where: { id: neg.id }, data: { clientId: null } });

    let d = await getVisitDetail(u.a, neg.id, NOW);
    expect(d.rented).toBeNull();
    expect(d.relatedVisits.map((r) => r.propertyCode).sort()).toEqual(["777222", "851787"]);
    expect(d.relatedVisits.some((r) => r.id === loose.id)).toBe(true);

    const property = await db.property.create({ data: { code: "851787" } });
    await db.opportunity.create({ data: { clientId: client.id, propertyId: property.id, status: "CLOSED_WON", stage: "SIGNED", signedAt: new Date("2026-10-05T12:00:00Z"), responsibleId: u.a.id, closedResponsibleId: u.a.id, firstDoneVisitAt: NOW, closedAt: NOW } });
    d = await getVisitDetail(u.a, neg.id, NOW);
    expect(d.rented).toMatchObject({ code: "851787" });
    // a consultora B não vê as visitas da A
    await db.visit.update({ where: { id: neg.id }, data: { consultantId: u.b.id } });
    expect((await getVisitDetail(u.b, neg.id, NOW)).relatedVisits).toHaveLength(0);

    await db.visit.update({ where: { id: neg.id }, data: { clientId: client.id } });
    const h = await listHistory(u.manager, {});
    expect(h.items.find((v) => v.id === neg.id)?.rentedCode).toBe("851787");
    expect(h.items.find((v) => v.id === liked.id)?.rentedCode).toBe("851787");
  });
});

describe("ainda decidindo × negócio", () => {
  it("visita 'ainda decidindo' cujo negócio caiu (ou fechou) sai do filtro", async () => {
    const client = await db.client.create({ data: { name: "Gabriela Cardoso" } });
    const property = await db.property.create({ data: { code: "695028" } });
    const at = new Date("2026-11-03T13:30:00Z");
    const v = await db.visit.create({ data: { origin: "MANUAL", assignmentStatus: "MANUAL", clientId: client.id, clientName: "Gabriela Cardoso", propertyCode: "695028", propertyId: property.id, consultantId: u.a.id, scheduledStart: at, scheduledEnd: new Date(at.getTime() + 1800_000), status: "DONE", evaluation: "UNDECIDED", note: "vai pensar", concludedAt: at } });
    const ids = async () => (await listHistory(u.manager, { status: "UNDECIDED" })).items.map((x) => x.id);
    expect(await ids()).toEqual([v.id]);
    const opp = await db.opportunity.create({ data: { clientId: client.id, propertyId: property.id, status: "FOLLOW_UP", responsibleId: u.a.id, firstDoneVisitAt: at } });
    await db.visit.update({ where: { id: v.id }, data: { opportunityId: opp.id } });
    expect(await ids()).toEqual([v.id]); // negócio em aberto: segue decidindo
    // negócio entrou numa etapa (ex.: análise de crédito): já decidiu
    await db.opportunity.update({ where: { id: opp.id }, data: { stage: "ANALYSIS" } });
    expect(await ids()).toEqual([]);
    expect((await listHistory(u.manager, {})).items.find((x) => x.id === v.id)?.opportunity).toMatchObject({ stage: "ANALYSIS" });
    await db.opportunity.update({ where: { id: opp.id }, data: { stage: null } });
    const lost = await db.reason.findFirstOrThrow({ where: { kind: "OPPORTUNITY_LOST" } });
    await db.opportunity.update({ where: { id: opp.id }, data: { status: "LOST", closedAt: NOW, lostReasonId: lost.id, lostOrigin: "LATER" } });
    expect(await ids()).toEqual([]);
    // no Histórico sem filtro ela continua, com o negócio para a etiqueta "Caiu"
    expect((await listHistory(u.manager, {})).items.find((x) => x.id === v.id)?.opportunity?.status).toBe("LOST");
  });
});

describe("Andamento: contratos assinados no mês", () => {
  it("lista os assinados no mês (assinado ou posse) pela consultora do fechamento, como o painel", async () => {
    const mk = async (name: string, code: string, closedAt: string, stage: "SIGNED" | "POSSESSION", responsibleId: string, closedResponsibleId: string) => {
      const client = await db.client.create({ data: { name } });
      const property = await db.property.create({ data: { code } });
      return db.opportunity.create({ data: { clientId: client.id, propertyId: property.id, status: "CLOSED_WON", stage, signedAt: new Date(`${closedAt}T00:00:00Z`), closedAt: new Date(`${closedAt}T00:00:00Z`), responsibleId, closedResponsibleId, firstDoneVisitAt: new Date("2026-09-25T15:00:00Z") } });
    };
    const out1 = await mk("Talita", "695028", "2026-10-31", "POSSESSION", u.a.id, u.a.id);
    const out2 = await mk("Aline", "700001", "2026-10-15", "SIGNED", u.a.id, u.a.id); // ainda sem posse
    const out3 = await mk("Hilário", "700002", "2026-10-20", "POSSESSION", u.b.id, u.a.id); // passou para B depois
    await mk("Loredana", "856408", "2026-11-25", "POSSESSION", u.a.id, u.a.id); // novembro
    await mk("Alessandro", "844054", "2026-09-30", "POSSESSION", u.a.id, u.a.id); // setembro
    const ids = async (f: Parameters<typeof listOpportunities>[1]) => (await listOpportunities(u.manager, f)).map((o) => o.id).sort();
    const oct = { signedFrom: "2026-10-01", signedTo: "2026-10-31" };
    expect(await ids({ ...oct, consultantId: u.a.id })).toEqual([out1.id, out2.id, out3.id].sort());
    expect(await ids({ ...oct, consultantId: u.a.id, status: "POSSESSION" })).toEqual([out1.id, out3.id].sort());
    expect(await ids({ ...oct, consultantId: u.b.id })).toEqual([]);
    // "Todas" acha pelo nome em qualquer situação
    expect((await listOpportunities(u.manager, { status: "ANY", q: "Aline" })).map((o) => o.id)).toEqual([out2.id]);
  });
});

describe("fechamento comercial", () => {
  it("contrato assinado na 1ª semana de novembro conta em outubro quando outubro fechou em 05/11 (painel e Andamento)", async () => {
    const { setCommercialClose, commercialRange } = await import("@/server/commercial-month");
    const { dashboard } = await import("@/server/queries");
    const mk = async (code: string, closedAt: string) => {
      const client = await db.client.create({ data: { name: `Cliente ${code}` } });
      const property = await db.property.create({ data: { code } });
      return db.opportunity.create({ data: { clientId: client.id, propertyId: property.id, status: "CLOSED_WON", stage: "SIGNED", signedAt: new Date(`${closedAt}T00:00:00Z`), closedAt: new Date(`${closedAt}T00:00:00Z`), responsibleId: u.a.id, closedResponsibleId: u.a.id, firstDoneVisitAt: new Date("2026-10-01T15:00:00Z") } });
    };
    await mk("1", "2026-10-02");
    await mk("2", "2026-10-31");
    await mk("3", "2026-11-04");
    await mk("4", "2026-11-10");
    const now = new Date("2026-11-30T15:00:00Z");
    const count = async (from: string, to: string) => (await dashboard(u.manager, { from, to, consultantId: u.a.id }, now)).metrics.closures.count;
    expect(await count("2026-10-01", "2026-10-31")).toBe(2); // sem fechamento informado: mês do calendário
    await expect(setCommercialClose(u.a, "2026-10", "2026-11-05")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setCommercialClose(u.manager, "2026-10", "2026-12-01")).rejects.toMatchObject({ code: "VALIDATION" });
    await setCommercialClose(u.manager, "2026-10", "2026-11-05");
    expect(await count("2026-10-01", "2026-10-31")).toBe(3); // 02/10, 31/10 e 04/11
    expect(await count("2026-11-01", "2026-11-30")).toBe(1); // novembro começa em 06/11
    const r = await commercialRange("2026-10");
    expect((await listOpportunities(u.manager, { signedFrom: r.from, signedTo: r.to, consultantId: u.a.id })).length).toBe(3);
  });
});

describe("Andamento: baixar a lista", () => {
  it("Excel/PDF com os filtros da tela (só paradas, mais paradas primeiro)", async () => {
    const { opportunityExport } = await import("@/server/opportunity-export");
    const { renderOpportunityPdf } = await import("@/server/opportunity-pdf");
    const mk = async (name: string, code: string, stageChangedAt: string) => {
      const client = await db.client.create({ data: { name } });
      const property = await db.property.create({ data: { code } });
      return db.opportunity.create({ data: { clientId: client.id, propertyId: property.id, status: "FOLLOW_UP", responsibleId: u.a.id, firstDoneVisitAt: new Date("2026-10-01T15:00:00Z"), createdAt: new Date(stageChangedAt), stageChangedAt: new Date(stageChangedAt) } });
    };
    await mk("Parada Antiga", "901", "2026-10-01T12:00:00Z");
    await mk("Parada Recente", "902", "2026-11-20T12:00:00Z");
    await mk("Em dia", "903", "2026-12-03T12:00:00Z");
    const now = new Date("2026-12-04T15:00:00Z");
    const all = await opportunityExport(u.manager, new URLSearchParams(), now);
    expect(all.rows.map((r) => r[0]).sort()).toEqual(["Em dia", "Parada Antiga", "Parada Recente"]);
    const stale = await opportunityExport(u.manager, new URLSearchParams({ paradas: "1" }), now);
    expect(stale.title).toBe("Oportunidades paradas");
    expect(stale.rows.map((r) => [r[0], r[4]])).toEqual([["Parada Antiga", "64"], ["Parada Recente", "14"]]);
    const pdf = await renderOpportunityPdf(stale);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  });
});
