const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const br = (k: string) => k.split("-").reverse().slice(0, 2).join("/");

type Person = { name: string; doneCents: number; units: number; pct: number; missingCents: number };

/** Barra de progresso da meta de uma consultora no mês (R$ e imóveis locados). */
export function GoalProgress({ person, targetCents, unitsTarget, compact }: { person: Person; targetCents: number; unitsTarget: number | null; compact?: boolean }) {
  const pct = Math.round(person.pct * 100);
  const hit = person.doneCents >= targetCents;
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        {compact ? <span className="font-semibold">{person.name}</span> : null}
        <span className="num text-[14px] text-ink-2">
          <strong className={`text-[18px] ${hit ? "text-good" : "text-ink"}`}>{brl(person.doneCents)}</strong> de {brl(targetCents)} · {pct}%
        </span>
      </div>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-tint" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, pct)} aria-label={`Meta de ${person.name}`}>
        <div className={`h-full rounded-full ${hit ? "bg-good" : "bg-accent"}`} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <p className="mt-1.5 text-[13px] text-ink-3">
        {person.units} contrato{person.units === 1 ? "" : "s"}
        {unitsTarget ? ` de ${unitsTarget} imóveis` : ""} · {hit ? "meta batida! 🎉" : `faltam ${brl(person.missingCents)}`}
      </p>
    </div>
  );
}

/** Cartão "Minha meta" (Minhas visitas): cada consultora vê só a própria. */
export function MyGoalCard({ goal }: { goal: { label: string; from: string; to: string; targetCents: number; unitsTarget: number | null; people: Person[] } }) {
  const me = goal.people[0];
  if (!me) return null;
  return (
    <div className="animate-rise mb-4 rounded-[24px] border border-line bg-surface px-5 py-4 shadow-card">
      <p className="mb-2 text-sm font-semibold">
        Minha meta de {goal.label} <span className="font-normal text-ink-3">· {br(goal.from)} a {br(goal.to)}</span>
      </p>
      <GoalProgress person={me} targetCents={goal.targetCents} unitsTarget={goal.unitsTarget} />
    </div>
  );
}
