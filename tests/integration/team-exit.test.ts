// Saída de consultora: último dia programado; depois sai do rodízio e a conta é desativada, sem apagar histórico.
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { applyDueExits, setLeaveDate } from "@/server/team-exit";
import { assignmentQueue } from "@/server/pre-analysis";
import { makeUsers, resetDb } from "../helpers/db";

let u: Awaited<ReturnType<typeof makeUsers>>;
beforeEach(async () => {
  await resetDb();
  u = await makeUsers();
});

describe("saída da equipe", () => {
  it("até o último dia segue no rodízio; no dia seguinte sai e a conta é desativada (visitas ficam)", async () => {
    const start = new Date("2026-12-01T15:00:00Z");
    await db.visit.create({ data: { origin: "MANUAL", assignmentStatus: "MANUAL", clientName: "Cliente Antigo", propertyCode: "1000", consultantId: u.a.id, scheduledStart: start, scheduledEnd: new Date(start.getTime() + 3600_000) } });
    await expect(setLeaveDate(u.a, u.b.id, "2026-12-20")).rejects.toMatchObject({ code: "FORBIDDEN" });

    const LAST = new Date("2026-12-20T20:00:00Z"); // 20/12, 17h em Brasília: ainda é o último dia
    expect(await setLeaveDate(u.manager, u.a.id, "2026-12-20", new Date("2026-12-15T15:00:00Z"))).toContain("No dia seguinte");
    expect((await assignmentQueue(LAST)).map((r) => r.id)).toContain(u.a.id);
    expect(await applyDueExits(LAST)).toBe(0);

    const NEXT = new Date("2026-12-21T12:00:00Z");
    expect((await assignmentQueue(NEXT)).map((r) => r.id)).toEqual([u.b.id]); // sai da vez mesmo antes do worker
    expect(await applyDueExits(NEXT)).toBe(1);
    const a = await db.user.findUniqueOrThrow({ where: { id: u.a.id } });
    expect(a).toMatchObject({ active: false });
    expect(a.deactivatedAt!.toISOString()).toBe("2026-12-21T02:59:00.000Z"); // 20/12 23h59 em Brasília
    expect(await db.visit.count({ where: { consultantId: u.a.id } })).toBe(1);
    expect(await applyDueExits(NEXT)).toBe(0);
  });

  it("data que já passou desativa na hora", async () => {
    const msg = await setLeaveDate(u.manager, u.b.id, "2026-12-10", new Date("2026-12-15T15:00:00Z"));
    expect(msg).toContain("saiu da equipe");
    expect((await db.user.findUniqueOrThrow({ where: { id: u.b.id } })).active).toBe(false);
  });
});

describe("ausência por atestado", () => {
  it("pula a consultora enquanto está fora e, na volta, alterna sem compensar a vez", async () => {
    await db.user.update({ where: { id: u.a.id }, data: { awayUntil: new Date("2026-12-19T00:00:00Z"), awayReason: "Atestado" } });
    const jasmin = await db.user.create({ data: { name: "Jasmin", email: "j@exemplo.test", role: "PRE_SERVICE" } });
    const send = (to: string, at: string) => db.preAnalysis.create({ data: { createdById: jasmin.id, consultantId: to, fullName: "Cliente", incomeBand: "4a6k", createdAt: new Date(at) } });
    const q = await assignmentQueue(new Date("2026-12-16T15:00:00Z"));
    expect(q.find((c) => c.id === u.a.id)).toMatchObject({ away: true, awayReason: "Atestado", isNext: false });
    // durante o atestado: 3 seguidas para a B
    await send(u.a.id, "2026-12-01T12:00:00Z");
    for (const d of ["16", "17", "18"]) await send(u.b.id, `2026-12-${d}T12:00:00Z`);
    // volta: recebe a próxima e depois alterna (não fica 3 seguidas)
    const back = new Date("2026-12-21T12:00:00Z");
    expect((await assignmentQueue(back)).find((c) => c.isNext)!.id).toBe(u.a.id);
    await send(u.a.id, "2026-12-21T12:30:00Z");
    expect((await assignmentQueue(back)).find((c) => c.isNext)!.id).toBe(u.b.id);
  });
});

describe("vez das visitas", () => {
  it("próxima é quem está há mais tempo sem visita nova; remarcação e as que ela mesma agendou não contam", async () => {
    const { visitQueue } = await import("@/server/visit-queue");
    const jasmin = await db.user.create({ data: { name: "Jasmin", email: "j2@exemplo.test", role: "PRE_SERVICE" } });
    const mk = (consultantId: string, createdAt: string, extra: Record<string, unknown> = {}) => {
      const start = new Date("2026-12-22T15:00:00Z");
      return db.visit.create({ data: { origin: "MANUAL", assignmentStatus: "MANUAL", clientName: "C", propertyCode: "1", consultantId, scheduledById: jasmin.id, scheduledStart: start, scheduledEnd: new Date(start.getTime() + 3600_000), createdAt: new Date(createdAt), ...extra } });
    };
    const NOW = new Date("2026-12-21T15:00:00Z");
    const a1 = await mk(u.a.id, "2026-12-20T12:00:00Z");
    await mk(u.b.id, "2026-12-21T10:00:00Z");
    expect((await visitQueue(NOW)).get(u.a.id)!.isNext).toBe(true);
    // B recebe uma remarcação e agenda uma própria: não muda a vez
    await mk(u.b.id, "2026-12-21T11:00:00Z", { rescheduledFromId: a1.id });
    await mk(u.a.id, "2026-12-21T12:00:00Z", { scheduledById: u.a.id });
    expect((await visitQueue(NOW)).get(u.a.id)!.isNext).toBe(true);
    // A recebe uma nova: vez passa para B
    await mk(u.a.id, "2026-12-21T13:00:00Z");
    expect((await visitQueue(NOW)).get(u.b.id)!.isNext).toBe(true);
    // B de atestado: vez fica com A
    await db.user.update({ where: { id: u.b.id }, data: { awayUntil: new Date("2026-12-23T00:00:00Z"), awayReason: "Atestado" } });
    expect((await visitQueue(NOW)).get(u.a.id)!.isNext).toBe(true);
  });
});
