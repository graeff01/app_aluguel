// Área de férias: períodos, saldo, prazo, avisos à gestão e ausência automática.
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { addVacationLeave, addVacationPeriod, applyVacationAway, defaultPeriod, sendVacationReminders, setVacationListed, vacationAlertsCount, vacationCandidates, vacationOverview } from "@/server/vacations";
import { makeUsers, resetDb } from "../helpers/db";

let u: Awaited<ReturnType<typeof makeUsers>>;
beforeEach(async () => {
  await resetDb();
  u = await makeUsers();
});
const at = (k: string) => new Date(`${k}T15:00:00Z`);

describe("férias", () => {
  it("período padrão: 12 meses e prazo de mais 12", () => {
    expect(defaultPeriod("2025-02-03")).toEqual({ endsOn: "2026-02-02", deadlineOn: "2027-02-02" });
  });

  it("lista: consultoras por padrão; a gestão adiciona e tira qualquer pessoa", async () => {
    const names = async () => (await vacationOverview(u.manager)).map((p) => p.id);
    expect(new Set((await vacationOverview(u.manager)).map((p) => p.role))).toEqual(new Set(["CONSULTANT"]));
    expect((await vacationCandidates(u.manager)).some((c) => c.id === u.manager.id)).toBe(true);
    await setVacationListed(u.manager, u.manager.id, true);
    expect(await names()).toContain(u.manager.id);
    await setVacationListed(u.manager, u.a.id, false);
    expect(await names()).not.toContain(u.a.id);
    await expect(setVacationListed(u.a, u.a.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("saldo, sobreposição, status, avisos e ausência", async () => {
    await expect(addVacationPeriod(u.a, { userId: u.a.id, startsOn: "2025-01-10" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const p = await addVacationPeriod(u.manager, { userId: u.a.id, startsOn: "2025-01-10" }); // fim 09/01/2026, prazo 09/01/2027
    await addVacationLeave(u.manager, { periodId: p.id, startsOn: "2026-03-02", endsOn: "2026-03-16" }, at("2026-02-01")); // 15 dias
    await expect(addVacationLeave(u.manager, { periodId: p.id, startsOn: "2026-03-10", endsOn: "2026-03-12" })).rejects.toMatchObject({ code: "VALIDATION" }); // sobreposta
    await expect(addVacationLeave(u.manager, { periodId: p.id, startsOn: "2026-06-01", endsOn: "2026-06-16" })).rejects.toMatchObject({ code: "VALIDATION" }); // 16 > saldo 15

    // a 40 dias do prazo: "vencendo", conta no menu e avisa a gestão uma vez (marco de 60 dias)
    const now = at("2026-11-30");
    const person = (await vacationOverview(u.manager, now)).find((x) => x.id === u.a.id)!;
    expect(person.periods[0]).toMatchObject({ days: 30, taken: 15, balance: 15, status: "due_soon" });
    expect(await vacationAlertsCount(now)).toBe(1);
    expect(await sendVacationReminders(now)).toBeGreaterThan(0);
    expect(await sendVacationReminders(now)).toBe(0);
    expect(await db.alert.count({ where: { userId: u.manager.id, tag: { startsWith: "ferias-" } } })).toBe(1);

    // férias marcadas: no primeiro dia ela fica ausente ("Férias") até o último
    await addVacationLeave(u.manager, { periodId: p.id, startsOn: "2026-12-14", endsOn: "2026-12-28" }, now);
    expect((await db.user.findUniqueOrThrow({ where: { id: u.a.id } })).awayUntil).toBeNull();
    expect(await applyVacationAway(at("2026-12-14"))).toBe(1);
    expect(await db.user.findUniqueOrThrow({ where: { id: u.a.id } })).toMatchObject({ awayUntil: new Date("2026-12-28T00:00:00Z"), awayReason: "Férias" });
    const after = (await vacationOverview(u.manager, at("2026-12-29"))).find((x) => x.id === u.a.id)!;
    expect(after.periods[0]).toMatchObject({ balance: 0, status: "done" });
    expect(await vacationAlertsCount(at("2026-12-29"))).toBe(0);
  });
});
