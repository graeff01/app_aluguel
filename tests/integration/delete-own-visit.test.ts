// Visita cadastrada à mão e duplicada com a agenda: quem cadastrou pode apagar (excluir); outras não.
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { setVisitExcluded } from "@/server/visits";
import { makeUsers, resetDb } from "../helpers/db";

let u: Awaited<ReturnType<typeof makeUsers>>;
beforeEach(async () => {
  await resetDb();
  u = await makeUsers();
});

describe("apagar a própria visita manual", () => {
  it("só quem cadastrou, só manual e sem evento no Google; voltar a incluir é da gestão", async () => {
    const start = new Date("2026-12-30T15:00:00Z");
    const base = { assignmentStatus: "MANUAL" as const, clientName: "Cliente Dup", propertyCode: "123", consultantId: u.a.id, scheduledStart: start, scheduledEnd: new Date(start.getTime() + 3600_000) };
    const mine = await db.visit.create({ data: { ...base, origin: "MANUAL", scheduledById: u.a.id } });
    const other = await db.visit.create({ data: { ...base, origin: "MANUAL", scheduledById: u.manager.id } });

    await expect(setVisitExcluded(u.a, other.id, true, "duplicada")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setVisitExcluded(u.b, mine.id, true, "duplicada")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setVisitExcluded(u.a, mine.id, true, "Duplicada com a agenda Google");
    expect((await db.visit.findUniqueOrThrow({ where: { id: mine.id } })).excluded).toBe(true);
    await expect(setVisitExcluded(u.a, mine.id, false, "volta")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setVisitExcluded(u.manager, mine.id, false, "volta");
    expect((await db.visit.findUniqueOrThrow({ where: { id: mine.id } })).excluded).toBe(false);
  });
});
