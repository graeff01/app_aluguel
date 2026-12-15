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
