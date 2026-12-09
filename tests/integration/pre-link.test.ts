// Pré-análise em nome de outra pessoa: ligar à visita de quem visitou (vira um processo só).
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { linkCandidates, linkPreAnalysisVisit, unlinkPreAnalysisVisit } from "@/server/pre-link";
import { makeUsers, resetDb } from "../helpers/db";

const NOW = new Date("2026-12-09T15:00:00Z");
let u: Awaited<ReturnType<typeof makeUsers>>;
let jasmin: { id: string; role: "PRE_SERVICE" };

beforeEach(async () => {
  await resetDb();
  u = await makeUsers();
  const j = await db.user.create({ data: { name: "Jasmin Pré", email: "jasmin@exemplo.test", role: "PRE_SERVICE" } });
  jasmin = { id: j.id, role: "PRE_SERVICE" };
});

describe("ligar pré-análise à visita", () => {
  it("liga, move a pré-análise para a consultora da visita e desliga", async () => {
    const pre = await db.preAnalysis.create({ data: { createdById: jasmin.id, consultantId: u.b.id, fullName: "Marido Titular", incomeBand: "4a6k" } });
    const start = new Date(NOW.getTime() - 2 * 86400_000);
    const visit = await db.visit.create({ data: { origin: "MANUAL", assignmentStatus: "MANUAL", clientName: "Esposa Visitante", phoneNormalized: "5551999990000", propertyCode: "555111", consultantId: u.a.id, scheduledStart: start, scheduledEnd: new Date(start.getTime() + 3600_000) } });

    // consultora que não é da pré-análise nem da visita: não pode
    const outsider = await db.user.create({ data: { name: "Outra", email: "c@exemplo.test", role: "CONSULTANT" } });
    await expect(linkPreAnalysisVisit({ id: outsider.id, role: "CONSULTANT" } as never, pre.id, visit.id)).rejects.toMatchObject({ code: "FORBIDDEN" });

    const found = await linkCandidates(jasmin, pre.id, "esposa", NOW);
    expect(found.map((v) => v.id)).toEqual([visit.id]);
    expect((await linkCandidates(jasmin, pre.id, "99990000", NOW)).length).toBe(1);

    expect(await linkPreAnalysisVisit(jasmin, pre.id, visit.id)).toEqual({ moved: true });
    expect((await db.visit.findUniqueOrThrow({ where: { id: visit.id } })).preAnalysisId).toBe(pre.id);
    expect((await db.preAnalysis.findUniqueOrThrow({ where: { id: pre.id } })).consultantId).toBe(u.a.id);
    // já ligada: some da busca e não liga a outra
    expect(await linkCandidates(jasmin, pre.id, "esposa", NOW)).toEqual([]);
    const pre2 = await db.preAnalysis.create({ data: { createdById: jasmin.id, consultantId: u.a.id, fullName: "Outro", incomeBand: "4a6k" } });
    await expect(linkPreAnalysisVisit(u.a, pre2.id, visit.id)).rejects.toMatchObject({ code: "INVALID_STATE" });

    await unlinkPreAnalysisVisit(u.a, pre.id, visit.id);
    expect((await db.visit.findUniqueOrThrow({ where: { id: visit.id } })).preAnalysisId).toBeNull();
  });
});
