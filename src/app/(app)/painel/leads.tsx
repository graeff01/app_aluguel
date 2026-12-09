import Link from "next/link";
import type { Metrics } from "@/lib/metrics";
import { fmt } from "@/lib/time";

type Leads = Metrics["leads"];
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

/** Visitas agrupadas por cliente: quantos leads visitaram e quantos cancelaram tudo (imóvel trocado não conta). */
export function LeadsView({ leads, rows, names, reasons }: { leads: Leads; rows: { name: string; leads: Leads }[]; names: Map<string, string>; reasons: Map<string, string> }) {
  if (!leads.total) return <p className="text-[14px] text-ink-3">Nenhuma visita no período.</p>;
  const tiles = [
    { label: "Leads com visita agendada", value: leads.total, detail: "clientes, não imóveis" },
    { label: "Visitaram", value: leads.visited, detail: `${pct(leads.visited, leads.total)} dos leads`, tone: "text-good" },
    { label: "Cancelaram tudo", value: leads.canceled, detail: `${pct(leads.canceled, leads.total)} dos leads`, tone: "text-bad" },
    { label: "Não compareceram", value: leads.noShow, detail: `${pct(leads.noShow, leads.total)} dos leads`, tone: "text-bad" },
    { label: "Remarcados / em aberto", value: leads.rescheduled + leads.open, detail: `${leads.rescheduled} remarcado${leads.rescheduled === 1 ? "" : "s"} · ${leads.open} em aberto` },
  ];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-3xl border border-line bg-surface p-4 shadow-card">
            <p className="text-[12px] font-bold tracking-[0.08em] text-ink-3 uppercase">{t.label}</p>
            <p className={`num mt-1 text-[26px] leading-tight font-bold ${t.tone ?? ""}`}>{t.value}</p>
            <p className="text-[13px] text-ink-3">{t.detail}</p>
          </div>
        ))}
      </div>
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-3xl border border-line bg-surface shadow-card">
          <table className="w-full min-w-[620px] text-[14px]">
            <thead>
              <tr className="border-b border-line text-left text-[12px] tracking-wide text-ink-3 uppercase">
                <th className="px-4 py-2.5 font-semibold">Consultora</th>
                <th className="px-4 py-2.5 text-right font-semibold">Leads</th>
                <th className="px-4 py-2.5 text-right font-semibold">Visitaram</th>
                <th className="px-4 py-2.5 text-right font-semibold">Cancelaram tudo</th>
                <th className="px-4 py-2.5 text-right font-semibold">Não compareceram</th>
                <th className="px-4 py-2.5 text-right font-semibold">Perda</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} className="border-b border-line last:border-b-0">
                  <td className="px-4 py-2.5 font-semibold">{r.name}</td>
                  <td className="num px-4 py-2.5 text-right">{r.leads.total}</td>
                  <td className="num px-4 py-2.5 text-right">{r.leads.visited}</td>
                  <td className="num px-4 py-2.5 text-right">{r.leads.canceled}</td>
                  <td className="num px-4 py-2.5 text-right">{r.leads.noShow}</td>
                  <td className="num px-4 py-2.5 text-right font-semibold text-bad">{pct(r.leads.canceled + r.leads.noShow, r.leads.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {leads.lost.length > 0 && (
        <details className="rounded-3xl border border-line bg-surface p-4 shadow-card">
          <summary className="cursor-pointer text-sm font-semibold">
            Ver os {leads.lost.length} lead{leads.lost.length === 1 ? "" : "s"} que cancelaram ou não compareceram
          </summary>
          <ul className="mt-3 divide-y divide-line">
            {leads.lost.map((l) => (
              <li key={l.key}>
                <Link href={`/visitas/${l.lastVisitId}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5 hover:text-accent">
                  <span className="font-semibold">{l.name ?? "Cliente sem nome"}</span>
                  <span className="text-[13px] text-ink-3">
                    {l.outcome === "CANCELED" ? "Cancelou" : "Não compareceu"} · {l.visits} imóve{l.visits === 1 ? "l" : "is"} · {fmt.date(l.last)}
                    {l.consultantId ? ` · ${names.get(l.consultantId)?.split(" ")[0] ?? ""}` : ""}
                    {l.reasonId ? ` · ${reasons.get(l.reasonId) ?? ""}` : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-[12px] text-ink-3">
        Cada cliente conta uma vez, mesmo com vários imóveis agendados. Visitou pelo menos um imóvel = visitou. Imóvel trocado por outro no mesmo horário não conta como cancelamento.
      </p>
    </div>
  );
}
