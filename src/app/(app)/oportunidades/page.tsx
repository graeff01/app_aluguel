import Link from "next/link";
import { requireActor } from "@/lib/require";
import { hasGlobalView } from "@/lib/authz";
import { listOpportunities } from "@/server/queries";
import { lastActivityOf } from "@/server/insights";
import { getSettings } from "@/lib/settings";
import { db } from "@/lib/db";
import { dayKey, fmt, startOfDayInTz } from "@/lib/time";
import { dealFunnel } from "@/server/deal-flow";
import { DEAL_STAGES, FELL_LABEL, FOLLOW_UP_LABEL, STAGE_LABEL, fellInDeal, situationLabel } from "@/lib/deal-stages";
import { Badge, Empty, Field, Input, PageHeader, Segmented, Select } from "@/components/ui";
import { Board, type BoardCard } from "./board";
import { commercialRange } from "@/server/commercial-month";
import { CommercialCloseForm } from "./commercial-close";

export const metadata = { title: "Andamento" };

export default async function OppsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const actor = await requireActor();
  const sp = await searchParams;
  const global = hasGlobalView(actor);
  const board = sp.vista === "quadro";
  const settings = await getSettings();
  const now = Date.now();
  // "Contrato assinado em" (mês) ou período vindo do painel (de/ate): mesma conta dos Fechamentos
  const signedMonth = /^\d{4}-\d{2}$/.test(sp.assinado ?? "") ? sp.assinado! : null;
  // mês comercial (ex.: outubro = 06/10 a 05/11), se a gestão informou o fechamento; senão, o mês do calendário
  const commercial = signedMonth ? await commercialRange(signedMonth) : null;
  const signedFrom = commercial ? commercial.from : sp.de;
  const signedTo = commercial ? commercial.to : sp.ate;
  const bySigned = !board && !!(signedFrom || signedTo);
  const opps = await listOpportunities(actor, { status: board ? "ALL" : sp.situacao, consultantId: sp.consultora, q: sp.q, ...(bySigned ? { signedFrom, signedTo } : {}) });
  const withIdle = opps.map((o) => {
    const last = lastActivityOf(o);
    const idleDays = Math.floor((now - last.getTime()) / 86400_000);
    const active = o.status === "FOLLOW_UP" || o.status === "DOCS_REVIEW";
    // parado: tempo na situação atual (e sem visita nova)
    const sinceStage = Math.floor((now - Math.max(o.stageChangedAt.getTime(), last.getTime())) / 86400_000);
    return { ...o, idleDays: sinceStage, stale: active && sinceStage >= settings.staleOpportunityDays };
  });
  const list = sp.paradas ? withIdle.filter((o) => o.stale).sort((a, b) => b.idleDays - a.idleDays) : withIdle;
  const consultants = global ? await db.user.findMany({ where: { role: "CONSULTANT" }, select: { id: true, name: true } }) : [];
  // funil e VGL: do período filtrado (contrato assinado em / período do painel) ou, sem filtro, do mês atual
  const monthKey = dayKey(new Date()).slice(0, 7);
  const [y, m] = monthKey.split("-").map(Number);
  const monthEnd = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const nextDay = (k: string) => dayKey(new Date(new Date(`${k}T12:00:00Z`).getTime() + 86400_000));
  const periodFrom = bySigned ? (signedFrom ?? "2000-01-01") : `${monthKey}-01`;
  const periodTo = bySigned ? (signedTo ? nextDay(signedTo) : nextDay(dayKey(new Date()))) : monthEnd;
  const funnel = await dealFunnel(actor, { from: startOfDayInTz(periodFrom), to: startOfDayInTz(periodTo), consultantId: global ? sp.consultora || null : actor.id });
  // com o filtro de contrato, o VGL é a soma exata dos contratos listados (mesma conta dos Fechamentos)
  const vgl = bySigned
    ? (() => {
        const won = opps.filter((o) => o.status === "CLOSED_WON");
        return {
          totalCents: won.reduce((a, o) => a + (o.contractValueCents ?? 0), 0),
          contracts: won.length,
          lease: won.filter((o) => o.dealType === "LEASE").length,
          intermediation: won.filter((o) => o.dealType === "INTERMEDIATION").length,
        };
      })()
    : funnel.vgl;
  const maxReach = Math.max(1, funnel.total);
  const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
  const keep = (over: Record<string, string | null>) => {
    const p = new URLSearchParams(Object.entries(sp).filter(([, v]) => v) as [string, string][]);
    for (const [k, v] of Object.entries(over)) v === null ? p.delete(k) : p.set(k, v);
    return `?${p}`;
  };
  const activeFilters = [sp.situacao && sp.situacao !== "OPEN", sp.consultora, sp.q, sp.paradas, bySigned].filter(Boolean).length;
  // últimos 12 meses para o filtro do contrato
  const months = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 15));
    const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    return { k, label: new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(d) };
  });
  const br = (k: string) => k.split("-").reverse().slice(0, 2).join("/");
  const signedLabel = signedMonth ? `${months.find((x) => x.k === signedMonth)?.label ?? signedMonth} (${br(signedFrom!)} a ${br(signedTo!)})` : signedFrom || signedTo ? `${signedFrom ? fmt.date(new Date(`${signedFrom}T15:00:00Z`)) : "…"} a ${signedTo ? fmt.date(new Date(`${signedTo}T15:00:00Z`)) : "…"}` : null;
  const periodName = bySigned ? (signedMonth ? (months.find((x) => x.k === signedMonth)?.label ?? signedMonth) : "do período") : "do mês";
  const panelPeriod = !signedMonth && (sp.de || sp.ate);
  const cards: BoardCard[] = withIdle.map((o) => ({
    id: o.id,
    version: o.version,
    column: o.status === "LOST" ? (fellInDeal(o) ? "FELL_DEAL" : "FELL_VISIT") : o.stage ?? (o.status === "CLOSED_WON" ? "SIGNED" : "FOLLOW"),
    client: o.client.name,
    property: o.property.code,
    responsible: o.responsible?.name ?? null,
    visits: o._count.visits,
    idleDays: o.idleDays,
    stale: o.stale,
    photoUrl: null,
  }));

  return (
    <>
      <PageHeader
        title="Andamento"
        subtitle="Negócios depois da visita, situação por situação até a posse. Atualize a cada etapa."
        action={
          <Segmented
            label="Visualização"
            items={[
              { href: keep({ vista: null }), label: "Lista", active: !board },
              { href: keep({ vista: "quadro" }), label: "Quadro", active: board },
            ]}
          />
        }
      />

      <section aria-label={`Funil ${periodName}`} className="mb-6 grid gap-3 lg:grid-cols-[1fr_280px]">
        <div className="rounded-3xl border border-line bg-surface p-5 shadow-card">
          <p className="mb-3 text-[12px] font-bold tracking-[0.12em] text-ink-3 uppercase">{bySigned ? <>Funil · {funnel.total} negócio{funnel.total === 1 ? "" : "s"} com 1ª visita em {signedLabel}</> : <>Funil do mês · {funnel.total} negócio{funnel.total === 1 ? "" : "s"} com 1ª visita no mês</>}</p>
          <ul className="space-y-1.5">
            {funnel.reached.map((r) => (
              <li key={r.stage} className="grid grid-cols-[minmax(0,250px)_1fr_auto] items-center gap-3 text-[13px]">
                <span className="truncate text-ink-2">{r.label}</span>
                <span className="h-5 overflow-hidden rounded-full bg-tint" aria-hidden>
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${(r.count / maxReach) * 100}%` }} />
                </span>
                <span className="num whitespace-nowrap">
                  <strong>{r.count}</strong>
                  {r.lost > 0 && <span className="text-bad"> · caiu {r.lost}</span>}
                  {funnel.avgDays[r.stage] !== null && <span className="text-ink-3"> · {String(funnel.avgDays[r.stage]).replace(".", ",")} d</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[12px] text-ink-3">Barra: quantos chegaram à etapa. “caiu”: quantos caíram nela. “d”: dias, em média, até a etapa seguinte.</p>
        </div>
        <div className="rounded-3xl border border-line bg-surface p-5 shadow-card">
          <p className="text-[12px] font-bold tracking-[0.12em] text-ink-3 uppercase">{bySigned ? <>VGL · <span className="normal-case">{signedLabel}</span></> : "VGL do mês"}</p>
          <p className="num mt-2 text-[30px] leading-none font-bold tracking-[-0.03em]">{brl(vgl.totalCents)}</p>
          <p className="mt-2 text-[13px] text-ink-3">
            {vgl.contracts} contrato{vgl.contracts === 1 ? "" : "s"} assinado{vgl.contracts === 1 ? "" : "s"}
            {vgl.contracts ? ` · ${vgl.lease} locação · ${vgl.intermediation} intermediação` : ""}
          </p>
        </div>
      </section>

      <details className="mb-6" open={activeFilters > 0}>
        <summary className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-line bg-surface px-4 text-sm font-semibold shadow-card">
          Filtros{activeFilters ? ` (${activeFilters})` : ""}
        </summary>
        <form className="mt-3 grid gap-x-3 rounded-3xl border border-line bg-surface p-5 shadow-card sm:grid-cols-3">
          {board && <input type="hidden" name="vista" value="quadro" />}
          {panelPeriod && (
            <div className="mb-4 flex flex-wrap items-center gap-2 sm:col-span-3">
              {sp.de && <input type="hidden" name="de" value={sp.de} />}
              {sp.ate && <input type="hidden" name="ate" value={sp.ate} />}
              <span className="inline-flex min-h-9 items-center gap-2 rounded-full bg-tint px-4 text-sm font-semibold">
                Contrato assinado de {signedLabel}
                <Link href={keep({ de: null, ate: null })} className="text-ink-3 hover:text-ink" aria-label="Remover período">
                  ✕
                </Link>
              </span>
              <span className="text-[12px] text-ink-3">Período vindo do painel. Escolher um mês abaixo substitui.</span>
            </div>
          )}
          {!board && (
            <Field label="Situação" htmlFor="situacao">
              <Select id="situacao" name="situacao" defaultValue={sp.situacao ?? "OPEN"}>
                <option value="OPEN">Abertas</option>
                <option value="ANY">Todas</option>
                <option value="CLOSED_WON">Fechados (assinado ou posse)</option>
                <option value="FOLLOW">{FOLLOW_UP_LABEL}</option>
                {DEAL_STAGES.map((s) => (
                  <option key={s} value={s}>
                    {STAGE_LABEL[s]}
                  </option>
                ))}
                <option value="LOST">{FELL_LABEL}</option>
              </Select>
            </Field>
          )}
          {global && (
            <Field label="Responsável" htmlFor="consultora">
              <Select id="consultora" name="consultora" defaultValue={sp.consultora ?? ""}>
                <option value="">Todas</option>
                {consultants.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {!board && (
            <Field label="Contrato assinado em" htmlFor="assinado" hint="Mesma conta dos Fechamentos do painel.">
              <Select id="assinado" name="assinado" defaultValue={signedMonth ?? ""}>
                <option value="">Qualquer data</option>
                {months.map((x) => (
                  <option key={x.k} value={x.k} className="capitalize">
                    {x.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Cliente ou imóvel" htmlFor="q">
            <Input id="q" name="q" defaultValue={sp.q} type="search" />
          </Field>
          <label className="mb-5 flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="paradas" value="1" defaultChecked={!!sp.paradas} className="size-5 accent-[var(--accent)]" />
            Só paradas há {settings.staleOpportunityDays}+ dias
          </label>
          <div className="flex gap-2 sm:col-span-3">
            <button className="min-h-12 rounded-full bg-primary px-6 font-semibold text-on-primary">Aplicar</button>
            <Link href={board ? "?vista=quadro" : "/oportunidades"} className="inline-flex min-h-12 items-center px-4 text-sm font-semibold text-ink-2">
              Limpar
            </Link>
          </div>
        </form>
      </details>

      {!board && global && signedMonth && commercial && (
        <CommercialCloseForm month={signedMonth} label={months.find((x) => x.k === signedMonth)?.label ?? signedMonth} closesOn={commercial.closesOn} />
      )}
      {!board && (
        <div className="mb-3 flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
          <p className="text-[14px] text-ink-2" aria-live="polite">
            <strong className="num text-[16px] text-ink">{list.length}</strong>{" "}
            {bySigned ? `contrato${list.length === 1 ? "" : "s"} assinado${list.length === 1 ? "" : "s"} em ${signedLabel}` : sp.paradas ? `parada${list.length === 1 ? "" : "s"}` : `oportunidade${list.length === 1 ? "" : "s"}`}
            {sp.consultora ? ` · ${consultants.find((c) => c.id === sp.consultora)?.name.split(" ")[0] ?? ""}` : ""}
          </p>
          {global && list.length > 0 && (
            <span className="flex gap-2">
              {(["csv", "pdf"] as const).map((f) => (
                <a
                  key={f}
                  href={`/api/export/oportunidades?${new URLSearchParams({ ...(Object.fromEntries(Object.entries(sp).filter(([k, v]) => v && k !== "vista")) as Record<string, string>), formato: f })}`}
                  download
                  className="press inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line-strong bg-surface px-4 text-[13px] font-semibold shadow-card"
                >
                  <span aria-hidden>↓</span> {f === "csv" ? "Excel" : "PDF"}
                </a>
              ))}
            </span>
          )}
        </div>
      )}
      {board ? (
        <Board cards={sp.paradas ? cards.filter((c) => c.stale) : cards} />
      ) : list.length === 0 ? (
        <Empty title="Nenhuma oportunidade" />
      ) : (
        <ul className="space-y-3">
          {list.map((o, i) => (
            <li key={o.id} className="animate-rise" style={{ animationDelay: `${Math.min(i, 10) * 35}ms` }}>
              <Link href={`/oportunidades/${o.id}`} className="press block rounded-3xl border border-line bg-surface p-4 shadow-card hover:shadow-float">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">{o.client.name}</p>
                    <p className="text-ink-2">
                      Imóvel {o.property.code} · ciclo {o.cycle} · {o._count.visits} visita{o._count.visits === 1 ? "" : "s"}
                    </p>
                    <p className="text-sm text-ink-3">
                      {o.status === "CLOSED_WON" && o.closedAt ? <strong className="font-semibold text-good">Contrato assinado em {fmt.date(new Date(o.closedAt.getTime() + 15 * 3600_000))} · </strong> : null}
                      1ª visita {fmt.date(o.firstDoneVisitAt)} · {o.responsible?.name ?? "sem responsável"}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <Badge tone={o.status === "CLOSED_WON" ? "good" : o.status === "LOST" ? "bad" : "info"}>{situationLabel(o)}</Badge>
                    {o.stale && <Badge tone="accent">Parado há {o.idleDays} dias</Badge>}
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
