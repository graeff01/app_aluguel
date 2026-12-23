// Cliente em busca adicionado à mão (sem visita): liga à ficha pelo telefone e não duplica a busca ativa.
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { startManualSearch } from "@/server/client-search";
import { makeUsers, resetDb } from "../helpers/db";

let u: Awaited<ReturnType<typeof makeUsers>>;
beforeEach(async () => {
  await resetDb();
  u = await makeUsers();
});

describe("cliente em busca manual", () => {
  it("consultora adiciona para si; gestão escolhe a consultora; mesmo telefone reaproveita a busca", async () => {
    await expect(startManualSearch(u.a, { name: "Ana Busca", phone: "123" })).rejects.toMatchObject({ code: "VALIDATION" });
    const r = await startManualSearch(u.a, { name: "Ana Busca", phone: "51 99876-5432", consultantId: u.b.id, origin: "Cancelou a visita" }, { maxBudget: "2.500", areas: "Centro" });
    expect(r.created).toBe(true);
    const s = await db.clientSearch.findUniqueOrThrow({ where: { id: r.id }, include: { client: { include: { phones: true } } } });
    expect(s).toMatchObject({ consultantId: u.a.id, maxBudgetCents: 250000, areas: ["Centro"], note: "Cancelou a visita", sourceVisitId: null });
    expect(s.client.phones[0].normalized).toBe("+5551998765432");

    await expect(startManualSearch(u.manager, { name: "Bia", phone: "51 99876-1111" })).rejects.toMatchObject({ code: "VALIDATION" });
    const again = await startManualSearch(u.manager, { name: "Ana Busca", phone: "(51) 99876-5432", consultantId: u.a.id });
    expect(again).toEqual({ id: r.id, created: false });
    expect(await db.clientSearch.count()).toBe(1);
  });
});
