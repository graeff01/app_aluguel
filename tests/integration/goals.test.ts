// Metas: redistribuição do que faltou/sobrou, fechamento depois do dia 5 e o lembrete para a gestão.
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { buildGoalYear, closeGoalMonth, closingDue, goalYear, individualGoals, saveGoalTargets, sendGoalClosingReminder } from "@/server/goals";
import { listAlerts } from "@/server/alerts";
import { makeUsers, resetDb } from "../helpers/db";

// planilha "Meta 2027", coluna Redistribuição
const PLAN = ["35.000,00", "56.218,68", "39.850,05", "49.706,49", "56.150,43", "42.403,74", "48.540,55", "37.939,05", "29.783,18", "55.234,74", "32.342,55", "29.783,18"];
let u: Awaited<ReturnType<typeof makeUsers>>;

beforeEach(async () => {
  await resetDb();
  u = await makeUsers();
});

describe("metas", () => {
  it("monta o ano como a planilha e redistribui o que faltou pelos meses seguintes", async () => {
    await expect(saveGoalTargets(u.a, 2027, [])).rejects.toMatchObject({ code: "FORBIDDEN" });
    await saveGoalTargets(u.manager, 2027, PLAN.map((t, i) => ({ month: i + 1, target: t, consultants: i === 0 ? "" : i === 1 ? "2" : "3", units: String(15 + i) })));
    const NOW = new Date("2027-03-10T15:00:00Z");
    let g = await goalYear(u.manager, 2027, NOW);
    expect(g.annualCents).toBe(51295264); // R$ 512.952,64
    expect(g.due).toEqual({ year: 2027, month: 2 }); // depois do dia 5: fechar fevereiro (janeiro ficou para trás também)

    // ainda não terminou: não fecha
    await expect(closeGoalMonth(u.manager, 2027, 3, { actual: "10.000" }, NOW)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await closeGoalMonth(u.manager, 2027, 1, { actual: "35.000,00", units: "15" }, NOW);
    // data do fechamento: depois do fim do mês e até hoje
    await expect(closeGoalMonth(u.manager, 2027, 2, { actual: "32.339,44", closedOn: "2027-02-20" }, NOW)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(closeGoalMonth(u.manager, 2027, 2, { actual: "32.339,44", closedOn: "2027-03-11" }, NOW)).rejects.toMatchObject({ code: "VALIDATION" });
    await closeGoalMonth(u.manager, 2027, 2, { actual: "32.339,44", units: "12", note: "férias", closedOn: "2027-03-06" }, NOW);
    expect((await db.monthlyGoal.findUniqueOrThrow({ where: { year_month: { year: 2027, month: 2 } } })).closedAt?.toISOString().slice(0, 10)).toBe("2027-03-06");
    g = await goalYear(u.manager, 2027, NOW);
    expect(g.due).toBeNull();
    expect(g.balanceCents).toBe(-2387924); // R$ 23.879,24 abaixo
    expect(g.perOpenCents).toBe(238792); // + R$ 2.387,92 em cada um dos 10 meses
    const mar = g.months.find((m) => m.month === 3)!;
    expect(mar).toMatchObject({ adjustedCents: 3985005 + 238792, state: "current", perConsultantCents: Math.round((3985005 + 238792) / 3) });
    expect(g.months.find((m) => m.month === 2)).toMatchObject({ state: "closed", diffCents: -2387924, unitsActual: 12, note: "férias" });
    // a soma das metas ajustadas que faltam + o realizado = a meta do ano (±arredondamento)
    const open = g.months.filter((m) => m.actualCents == null).reduce((a, m) => a + m.adjustedCents, 0);
    expect(Math.abs(open + g.realizedCents - g.annualCents)).toBeLessThan(10);
    expect(g.neededPerMonthCents).toBe(Math.round((51295264 - 3500000 - 3233944) / 10));
  });

  it("acima da meta: os próximos meses ficam com menos; o lembrete sai uma vez por dia até fechar", async () => {
    const rows = PLAN.map((t, i) => ({ month: i + 1, targetCents: Number(t.replace(/\./g, "").replace(",", "")), consultants: 3, unitsTarget: null, actualCents: null as number | null, unitsActual: null, note: null, closedAt: null }));
    rows[0].actualCents = 4000000; // janeiro: R$ 5.000 acima
    const g = buildGoalYear(2027, rows, new Date("2027-02-10T15:00:00Z"));
    expect(g.perOpenCents).toBe(-Math.round(500000 / 11));
    expect(closingDue([{ year: 2027, month: 1, actualCents: null }], new Date("2027-02-05T15:00:00Z"))).toBeNull(); // dia 5: ainda não
    expect(closingDue([{ year: 2027, month: 1, actualCents: null }], new Date("2027-02-06T15:00:00Z"))).toEqual({ year: 2027, month: 1 });
    expect(closingDue([{ year: 2026, month: 12, actualCents: null }], new Date("2027-01-08T15:00:00Z"))).toEqual({ year: 2026, month: 12 });

    await saveGoalTargets(u.manager, 2027, [{ month: 1, target: "35.000" }]);
    const day = new Date("2027-02-06T15:00:00Z");
    expect(await sendGoalClosingReminder(day)).toBeGreaterThan(0);
    expect(await sendGoalClosingReminder(new Date(day.getTime() + 3600_000))).toBe(0); // mesmo dia
    expect((await listAlerts(u.manager)).map((a) => [a.title, a.url])).toEqual([["Fechamento de janeiro: informe o realizado", "/metas?ano=2027"]]);
    expect(await listAlerts(u.a)).toEqual([]); // consultora não recebe
    await closeGoalMonth(u.manager, 2027, 1, { actual: "36.000" }, day);
    expect(await sendGoalClosingReminder(new Date(day.getTime() + 86400_000))).toBe(0);
  });
});

describe("meta individual", () => {
  it("divide a meta do mês pelas consultoras e soma os contratos assinados no mês comercial de cada uma", async () => {
    await saveGoalTargets(u.manager, 2026, [{ month: 11, target: "20.000,00", consultants: "2", units: "18" }, { month: 12, target: "30.000,00", consultants: "2", units: "18" }]);
    await db.commercialClose.create({ data: { month: "2026-11", closesOn: new Date("2026-12-05T00:00:00Z") } });
    let k = 0;
    const sign = async (closedAt: string, who: string, cents: number) => {
      const client = await db.client.create({ data: { name: `Cliente ${++k}` } });
      const property = await db.property.create({ data: { code: `9${k}000` } });
      const at = new Date(`${closedAt}T00:00:00Z`);
      await db.opportunity.create({ data: { clientId: client.id, propertyId: property.id, status: "CLOSED_WON", stage: "SIGNED", signedAt: at, closedAt: at, responsibleId: who, closedResponsibleId: who, firstDoneVisitAt: at, contractValueCents: cents } });
    };
    await sign("2026-11-20", u.a.id, 300000);
    await sign("2026-12-04", u.a.id, 250000); // ainda conta em novembro (fechou em 05/12)
    await sign("2026-12-06", u.a.id, 999900); // já é dezembro
    await sign("2026-11-21", u.b.id, 100000);
    // 03/12: ainda é o mês comercial de novembro
    const nov = (await individualGoals(new Date("2026-12-03T15:00:00Z")))!;
    expect(nov).toMatchObject({ month: 11, targetCents: 1000000, unitsTarget: 9, from: "2026-11-01", to: "2026-12-05" });
    expect(nov.people.find((p) => p.id === u.a.id)).toMatchObject({ doneCents: 550000, units: 2, missingCents: 450000 });
    // cada consultora vê só a própria
    const mine = (await individualGoals(new Date("2026-12-10T15:00:00Z"), u.b.id))!;
    expect(mine).toMatchObject({ month: 12, targetCents: 1500000, from: "2026-12-06" });
    expect(mine.people).toHaveLength(1);
    expect(mine.people[0]).toMatchObject({ id: u.b.id, doneCents: 0 });
  });
});
