type Dw = { visits: number; visitors: number; contracts: number };
type Row = { name: string; dw: Dw };

const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}%` : "—");
const ratio = (n: number, d: number) => (d ? (n / d).toLocaleString("pt-BR", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) : "—");

function csv(rows: Row[], total: Dw) {
  const head = ["Consultora", "Visitas", "Visitantes", "Contratos", "Visitantes/visitas", "Visitas por visitante", "Contratos/visitantes", "Visitantes por contrato"];
  const line = (name: string, d: Dw) => [name, d.visits, d.visitors, d.contracts, pct(d.visitors, d.visits), ratio(d.visits, d.visitors), pct(d.contracts, d.visitors), ratio(d.visitors, d.contracts)];
  return "﻿" + [head, ...rows.map((r) => line(r.name, r.dw)), line("Equipe", total)].map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\n");
}

/** Funil no formato do DW: visitas (por imóvel), visitantes (por pessoa) e contratos, com as mesmas taxas. */
export function DwFunnel({ total, rows, period }: { total: Dw; rows: Row[]; period: string }) {
  const steps = [
    { label: "Visitas", hint: "imóveis visitados", value: total.visits, rate: null },
    { label: "Visitantes", hint: "pessoas únicas", value: total.visitors, rate: { label: "visitantes / visitas", v: pct(total.visitors, total.visits) }, side: { label: "visitas por visitante", v: ratio(total.visits, total.visitors) } },
    { label: "Contratos", hint: "assinados no período", value: total.contracts, rate: { label: "contratos / visitantes", v: pct(total.contracts, total.visitors) }, side: { label: "visitantes por contrato", v: ratio(total.visitors, total.contracts) } },
  ];
  const max = Math.max(1, total.visits);
  return (
    <div className="space-y-4">
      <div className="rounded-3xl border border-line bg-surface p-5 shadow-card">
        <ul className="space-y-3">
          {steps.map((s) => (
            <li key={s.label} className="grid grid-cols-[110px_1fr] items-center gap-3 sm:grid-cols-[130px_1fr_150px_150px]">
              <span>
                <span className="block text-[12px] font-bold tracking-[0.1em] text-ink-3 uppercase">{s.label}</span>
                <span className="num block text-[26px] leading-tight font-bold tracking-[-0.03em]">{s.value}</span>
              </span>
              <span className="h-6 overflow-hidden rounded-full bg-tint" aria-hidden>
                <span className="block h-full rounded-full bg-accent" style={{ width: `${(s.value / max) * 100}%` }} />
              </span>
              <span className="col-span-2 text-[13px] text-ink-3 sm:col-span-1">
                {s.rate ? (
                  <>
                    <strong className="num text-[15px] text-ink">{s.rate.v}</strong> {s.rate.label}
                  </>
                ) : (
                  s.hint
                )}
              </span>
              <span className="col-span-2 text-[13px] text-ink-3 sm:col-span-1">
                {s.side && (
                  <>
                    <strong className="num text-[15px] text-ink">{s.side.v}</strong> {s.side.label}
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-[12px] text-ink-3">
          Visitas: cada imóvel com visita realizada. Visitantes: cada pessoa conta uma vez, mesmo que tenha visto vários imóveis (pela ficha do cliente). Contratos: assinados de {period}. Para comparar com o DW, use o mês do calendário (ex.: 01/10 a 31/10).
        </p>
      </div>
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-3xl border border-line bg-surface shadow-card">
          <table className="w-full min-w-[640px] text-[14px]">
            <thead>
              <tr className="border-b border-line text-left text-[12px] tracking-wide text-ink-3 uppercase">
                <th className="px-4 py-2.5 font-semibold">Consultora</th>
                <th className="px-4 py-2.5 text-right font-semibold">Visitas</th>
                <th className="px-4 py-2.5 text-right font-semibold">Visitantes</th>
                <th className="px-4 py-2.5 text-right font-semibold">Contratos</th>
                <th className="px-4 py-2.5 text-right font-semibold">Visitas por visitante</th>
                <th className="px-4 py-2.5 text-right font-semibold">Contratos / visitantes</th>
              </tr>
            </thead>
            <tbody>
              {[...rows, { name: "Equipe", dw: total }].map((r) => (
                <tr key={r.name} className={r.name === "Equipe" ? "font-bold" : "border-b border-line"}>
                  <td className="px-4 py-2.5 font-semibold">{r.name}</td>
                  <td className="num px-4 py-2.5 text-right">{r.dw.visits}</td>
                  <td className="num px-4 py-2.5 text-right">{r.dw.visitors}</td>
                  <td className="num px-4 py-2.5 text-right">{r.dw.contracts}</td>
                  <td className="num px-4 py-2.5 text-right">{ratio(r.dw.visits, r.dw.visitors)}</td>
                  <td className="num px-4 py-2.5 text-right">{pct(r.dw.contracts, r.dw.visitors)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <a
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv(rows, total))}`}
        download={`funil-dw-${period.replace(/[^0-9]+/g, "-")}.csv`}
        className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-sm font-semibold shadow-card"
      >
        Baixar planilha (Excel)
      </a>
    </div>
  );
}
