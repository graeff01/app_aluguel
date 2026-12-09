import Link from "next/link";
import { notFound } from "next/navigation";
import { requireActor } from "@/lib/require";
import { appMonthReference, canManageGoals, goalYear, individualGoals, MONTHS } from "@/server/goals";
import { GoalProgress } from "@/components/goal-card";
import { db } from "@/lib/db";
import { dayKey } from "@/lib/time";
import { Empty, PageHeader, cx } from "@/components/ui";
import { CloseMonthForm, GoalsForm } from "./forms";

export const metadata = { title: "Metas" };

const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const signed = (c: number) => `${c > 0 ? "+" : c < 0 ? "−" : ""}${brl(Math.abs(c))}`;
const STATE = {
  closed: { label: "Fechado", cls: "bg-tint text-ink-2" },
  pending: { label: "Aguardando fechamento", cls: "bg-warn-soft text-warn" },
  current: { label: "Em andamento", cls: "bg-accent-soft text-accent-strong" },
  future: { label: "Próximo", cls: "bg-surface-2 text-ink-3" },
} as const;

export default async function GoalsPage({ searchParams }: { searchParams: Promise<{ ano?: string; editar?: string; salvo?: string }> }) {
  const actor = await requireActor();
  if (!canManageGoals(actor)) notFound();
  const sp = await searchParams;
  const now = new Date();
  const thisYear = Number(dayKey(now).slice(0, 4));
  const year = /^\d{4}$/.test(sp.ano ?? "") ? Number(sp.ano) : thisYear;
  const g = await goalYear(actor, year, now);
  const editing = !!sp.editar || !g.hasGoals;
  const raw = editing ? await db.monthlyGoal.findMany({ where: { year }, select: { month: true, targetCents: true, consultants: true, unitsTarget: true } }) : [];
  const due = g.due && g.due.year === year ? g.months.find((m) => m.month === g.due!.month) : null;
  const people = year === thisYear ? await individualGoals(now) : null;
  const ref = due ? await appMonthReference(year, due.month) : null;

  const yearNav = (
    <nav aria-label="Ano" className="flex items-center gap-1">
      <Link href={`/metas?ano=${year - 1}`} aria-label="Ano anterior" className="press grid size-10 place-items-center rounded-full border border-line-strong bg-surface text-[18px]">
        ‹
      </Link>
      <span className="num min-w-16 text-center text-[17px] font-bold">{year}</span>
      <Link href={`/metas?ano=${year + 1}`} aria-label="Próximo ano" className="press grid size-10 place-items-center rounded-full border border-line-strong bg-surface text-[18px]">
        ›
      </Link>
    </nav>
  );

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Metas" subtitle="A meta da locação mês a mês. Depois do dia 5, informe o realizado do mês que fechou: o app reajusta os próximos meses." action={yearNav} />
      {sp.salvo && <p role="status" className="mb-5 rounded-2xl bg-good-soft px-4 py-3 text-sm font-semibold text-good">✓ Metas de {year} salvas.</p>}

      {editing ? (
        <>
          {!g.hasGoals && (
            <div className="mb-4">
              <Empty title={`Ainda não há metas para ${year}`} icon="◎">
                Preencha a meta de cada mês (como na planilha), a quantidade de consultoras e os imóveis previstos.
              </Empty>
            </div>
          )}
          <GoalsForm year={year} initial={raw} />
          {g.hasGoals && (
            <Link href={`/metas?ano=${year}`} className="mt-3 inline-flex min-h-11 items-center text-[14px] font-semibold text-ink-2">
              ← Voltar sem salvar
            </Link>
          )}
        </>
      ) : (
        <>
          {due && (
            <section aria-labelledby="t-fechamento" className="mb-6 rounded-3xl border border-warn/40 bg-warn-soft p-4 sm:p-5">
              <h2 id="t-fechamento" className="text-[17px] font-bold">
                Fechamento de {MONTHS[due.month - 1]}
              </h2>
              <p className="mb-3 text-[13px] text-ink-2">
                Meta do mês: <strong>{brl(due.adjustedCents)}</strong>
                {due.adjustedCents !== due.targetCents ? <span className="text-ink-3"> (planilha: {brl(due.targetCents)})</span> : null}
                {ref && ref.contracts > 0 ? (
                  <span className="text-ink-3">
                    {" "}
                    · no app: {ref.contracts} contrato{ref.contracts > 1 ? "s" : ""} assinado{ref.contracts > 1 ? "s" : ""}, VGL {brl(ref.vglCents)}
                  </span>
                ) : null}
              </p>
              <CloseMonthForm year={year} month={due.month} today={dayKey(now)} />
            </section>
          )}

          <section aria-label="Resumo do ano" className="mb-4 grid grid-cols-2 divide-line overflow-hidden rounded-3xl border border-line bg-surface shadow-card sm:grid-cols-4 sm:divide-x">
            {[
              ["Meta do ano", brl(g.annualCents), g.unitsTarget ? `${g.unitsTarget} imóveis previstos` : ""],
              ["Realizado", brl(g.realizedCents), `${Math.round(g.pct * 100)}% da meta${g.unitsActual ? ` · ${g.unitsActual} imóveis` : ""}`],
              ["Falta", brl(g.remainingCents), `${g.openMonths} ${g.openMonths === 1 ? "mês" : "meses"} pela frente`],
              ["Precisa por mês", g.openMonths ? brl(g.neededPerMonthCents) : "—", "em média, para bater o ano"],
            ].map(([k, v, hint]) => (
              <div key={k} className="p-4">
                <p className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">{k}</p>
                <p className="num mt-1 text-[24px] leading-none font-bold tracking-[-0.02em]">{v}</p>
                {hint && <p className="mt-1.5 text-[12px] text-ink-3">{hint}</p>}
              </div>
            ))}
          </section>
          <div className="mb-4 h-2 overflow-hidden rounded-full bg-tint" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(g.pct * 100)} aria-label="Realizado do ano">
            <span className="block h-full rounded-full bg-good" style={{ width: `${Math.min(100, g.pct * 100)}%` }} />
          </div>
          {people && people.people.length > 0 && (
            <section aria-labelledby="t-individual" className="mb-6 rounded-3xl border border-line bg-surface p-4 shadow-card sm:p-5">
              <h2 id="t-individual" className="text-[17px] font-bold">
                Por consultora · <span className="capitalize">{people.label}</span>
              </h2>
              <p className="mb-4 text-[13px] text-ink-3">
                Meta de cada uma: {brl(people.targetCents)}
                {people.unitsTarget ? ` e ${people.unitsTarget} imóveis` : ""} (a meta do mês dividida pelas consultoras). Realizado: contratos assinados no app de{" "}
                {people.from.split("-").reverse().slice(0, 2).join("/")} a {people.to.split("-").reverse().slice(0, 2).join("/")}. Cada consultora vê só a própria, em Minhas visitas.
              </p>
              <ul className="space-y-4">
                {people.people.map((p) => (
                  <li key={p.id}>
                    <GoalProgress person={p} targetCents={people.targetCents} unitsTarget={people.unitsTarget} compact />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {g.months.some((m) => m.state === "closed") && (
            <p className={cx("mb-6 rounded-2xl px-4 py-3 text-[14px] font-semibold", g.balanceCents >= 0 ? "bg-good-soft text-good" : "bg-bad-soft text-bad")}>
              {g.balanceCents >= 0 ? `Até aqui, ${brl(g.balanceCents)} acima da meta` : `Até aqui, ${brl(-g.balanceCents)} abaixo da meta`}
              {g.openMonths > 0 && g.perOpenCents !== 0 ? ` — cada um dos ${g.openMonths} meses seguintes fica com ${signed(g.perOpenCents)} na meta.` : "."}
            </p>
          )}

          <ul className="space-y-2">
            {g.months.map((m) => {
              const st = STATE[m.state];
              const bar = m.actualCents != null ? Math.min(1, m.pct ?? 0) : 0;
              return (
                <li key={m.month} className={cx("rounded-2xl border bg-surface p-4 shadow-card", m.state === "current" ? "border-accent/40" : "border-line")}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <p className="w-24 text-[16px] font-bold capitalize">{m.label}</p>
                    <span className={cx("rounded-full px-2.5 py-0.5 text-[12px] font-bold", st.cls)}>
                      {st.label}
                      {m.state === "closed" && m.closedAt ? ` em ${dayKey(m.closedAt).split("-").reverse().slice(0, 2).join("/")}` : ""}
                    </span>
                    {m.state === "closed" && m.diffCents != null && (
                      <span className={cx("ml-auto text-[14px] font-bold", m.diffCents >= 0 ? "text-good" : "text-bad")}>
                        {signed(m.diffCents)} <span className="font-semibold text-ink-3">({Math.round((m.pct ?? 0) * 100)}%)</span>
                      </span>
                    )}
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[13px] sm:grid-cols-4">
                    <div>
                      <p className="text-[11px] font-semibold tracking-wide text-ink-3 uppercase">Meta</p>
                      <p className="num font-semibold">
                        {m.state === "closed" || m.adjustedCents === m.targetCents ? (
                          brl(m.targetCents)
                        ) : (
                          <>
                            {brl(m.adjustedCents)} <span className={cx("text-[12px]", m.adjustedCents > m.targetCents ? "text-bad" : "text-good")}>({signed(m.adjustedCents - m.targetCents)})</span>
                          </>
                        )}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold tracking-wide text-ink-3 uppercase">Realizado</p>
                      <p className="num font-semibold">{m.actualCents != null ? brl(m.actualCents) : "—"}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold tracking-wide text-ink-3 uppercase">Imóveis</p>
                      <p className="num font-semibold">
                        {m.unitsActual != null ? `${m.unitsActual}` : "—"}
                        {m.unitsTarget ? <span className="font-normal text-ink-3"> / {m.unitsTarget} previstos</span> : null}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold tracking-wide text-ink-3 uppercase">Por consultora</p>
                      <p className="num font-semibold">
                        {m.perConsultantCents != null ? brl(m.perConsultantCents) : "—"}
                        {m.consultants ? <span className="font-normal text-ink-3"> · {m.consultants}</span> : null}
                      </p>
                    </div>
                  </div>
                  {m.actualCents != null && (
                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-tint" aria-hidden>
                      <span className={cx("block h-full rounded-full", (m.pct ?? 0) >= 1 ? "bg-good" : "bg-warn")} style={{ width: `${bar * 100}%` }} />
                    </div>
                  )}
                  {m.note && <p className="mt-2 text-[12px] text-ink-3">“{m.note}”</p>}
                  {(m.state === "closed" || (m.state === "pending" && !(due && due.month === m.month))) && (
                    <div className="mt-2 flex flex-wrap items-start gap-2">
                      {m.state === "pending" ? <CloseMonthForm year={year} month={m.month} today={dayKey(now)} /> : <CloseMonthForm year={year} month={m.month} today={dayKey(now)} compact initial={{ actual: m.actualCents, units: m.unitsActual, note: m.note, closedOn: m.closedAt ? dayKey(m.closedAt) : null }} />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <Link href={`/metas?ano=${year}&editar=1`} className="mt-5 inline-flex min-h-11 items-center rounded-full border border-line-strong px-4 text-[14px] font-semibold">
            Editar metas de {year}
          </Link>
        </>
      )}
    </div>
  );
}
