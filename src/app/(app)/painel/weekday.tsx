import { cx } from "@/components/ui";

const DAYS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];
type Row = { scheduled: number; done: number; positive: number; canceled: number; noShow: number };
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
/** Dia com poucas visitas não vira destaque de taxa (1 cancelada em 2 não diz nada). */
const MIN_FOR_RATE = 5;

/** Visitas por dia da semana: agendadas, realizadas, canceladas, não compareceu e positivas; destaca o melhor e o pior dia. */
export function WeekdayTable({ rows }: { rows: Row[] }) {
  const total = rows.reduce((a, r) => a + r.scheduled, 0);
  if (!total) return <p className="text-[14px] text-ink-3">Nenhuma visita no período.</p>;
  const maxDone = Math.max(...rows.map((r) => r.done));
  const bestDone = rows.findIndex((r) => r.done === maxDone && r.done > 0);
  const rated = rows.map((r, i) => ({ i, rate: r.scheduled >= MIN_FOR_RATE ? r.canceled / r.scheduled : -1, n: r.canceled }));
  const worst = rated.reduce((a, b) => (b.rate > a.rate ? b : a), { i: -1, rate: 0, n: 0 });
  const maxScheduled = Math.max(...rows.map((r) => r.scheduled), 1);
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2 text-[13px] font-semibold">
        {bestDone >= 0 && (
          <span className="rounded-full bg-good-soft px-3 py-1 text-good">
            Mais visitas realizadas: {DAYS[bestDone].toLowerCase()} ({rows[bestDone].done})
          </span>
        )}
        {worst.i >= 0 && worst.rate > 0 && (
          <span className="rounded-full bg-bad-soft px-3 py-1 text-bad">
            Mais cancelamentos: {DAYS[worst.i].toLowerCase()} ({pct(rows[worst.i].canceled, rows[worst.i].scheduled)}% das agendadas)
          </span>
        )}
      </div>
      <div className="overflow-x-auto rounded-3xl border border-line bg-surface shadow-card">
        <table className="w-full min-w-[560px] text-[14px]">
          <thead>
            <tr className="border-b border-line text-left text-[12px] tracking-wide text-ink-3 uppercase">
              <th className="px-4 py-2.5 font-semibold">Dia</th>
              <th className="px-4 py-2.5 font-semibold">Agendadas</th>
              <th className="px-4 py-2.5 text-right font-semibold">Realizadas</th>
              <th className="px-4 py-2.5 text-right font-semibold">Positivas</th>
              <th className="px-4 py-2.5 text-right font-semibold">Canceladas</th>
              <th className="px-4 py-2.5 text-right font-semibold">Não compareceu</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={DAYS[i]} className={cx("border-b border-line last:border-b-0", !r.scheduled && "text-ink-3")}>
                <td className="px-4 py-2.5 font-semibold">{DAYS[i]}</td>
                <td className="px-4 py-2.5">
                  <span className="flex items-center gap-2">
                    <span className="num w-8 text-right">{r.scheduled}</span>
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-tint" aria-hidden>
                      <span className="block h-full rounded-full bg-accent" style={{ width: `${(r.scheduled / maxScheduled) * 100}%` }} />
                    </span>
                  </span>
                </td>
                <td className={cx("num px-4 py-2.5 text-right", i === bestDone && "font-bold text-good")}>
                  {r.done} <span className="text-[12px] font-normal text-ink-3">({pct(r.done, r.scheduled)}%)</span>
                </td>
                <td className="num px-4 py-2.5 text-right">{r.positive}</td>
                <td className={cx("num px-4 py-2.5 text-right", i === worst.i && worst.rate > 0 && "font-bold text-bad")}>
                  {r.canceled} <span className="text-[12px] font-normal text-ink-3">({pct(r.canceled, r.scheduled)}%)</span>
                </td>
                <td className="num px-4 py-2.5 text-right">{r.noShow}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[12px] text-ink-3">Percentuais sobre as agendadas do dia. O destaque de cancelamento considera só dias com {MIN_FOR_RATE} ou mais visitas.</p>
    </div>
  );
}
