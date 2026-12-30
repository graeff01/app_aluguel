import { notFound } from "next/navigation";
import { requireActor } from "@/lib/require";
import { dayKey } from "@/lib/time";
import { ROLE_LABEL } from "@/lib/labels";
import { Badge, Empty, PageHeader, cx, type Tone } from "@/components/ui";
import { InlineAction } from "@/components/inline-action";
import {
  canManageVacations,
  vacationCandidates,
  vacationOverview,
  VACATION_STATUS_LABEL,
  VACATION_WARN_DAYS,
  type VacationPerson,
  type VacationStatus,
} from "@/server/vacations";
import {
  deleteVacationLeaveAction,
  deleteVacationPeriodAction,
  setVacationListedAction,
} from "@/app/actions/vacations";
import { AddPersonForm, LeaveForm, PeriodEditForm, PeriodForm } from "./forms";

export const metadata = { title: "Férias" };

const br = (k: string) => k.split("-").reverse().join("/");
const TONE: Record<VacationStatus, Tone> = {
  overdue: "bad",
  due_soon: "warn",
  ok: "good",
  accruing: "neutral",
  done: "neutral",
};
const ORDER: (VacationStatus | null)[] = [
  "overdue",
  "due_soon",
  "ok",
  "accruing",
  "done",
  null,
];
const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? "" : "s"}`;

function deadlineText(p: {
  status: VacationStatus;
  daysToDeadline: number;
  deadlineOn: string;
}) {
  if (p.status === "overdue") return `venceu em ${br(p.deadlineOn)}`;
  if (p.status === "done") return `prazo ${br(p.deadlineOn)}`;
  return `tirar até ${br(p.deadlineOn)}${p.status === "due_soon" ? ` · faltam ${plural(p.daysToDeadline, "dia")}` : ""}`;
}

export default async function VacationsPage() {
  const actor = await requireActor();
  if (!canManageVacations(actor)) notFound();
  const now = new Date();
  const today = dayKey(now);
  const candidates = await vacationCandidates(actor);
  const people = (await vacationOverview(actor, now)).sort(
    (a, b) =>
      ORDER.indexOf(a.worst) - ORDER.indexOf(b.worst) ||
      a.name.localeCompare(b.name),
  );
  const count = (s: VacationStatus) =>
    people.reduce(
      (a, p) => a + p.periods.filter((x) => x.status === s).length,
      0,
    );
  const onLeave = people.filter((p) => p.onLeave);
  const upcoming = people.filter(
    (p) =>
      p.next &&
      p.next.startsOn <= dayKey(new Date(now.getTime() + 30 * 86400_000)),
  );

  const stats = [
    { n: count("overdue"), label: "Prazo vencido", cls: "text-bad" },
    {
      n: count("due_soon"),
      label: `Vencendo (${VACATION_WARN_DAYS} dias)`,
      cls: "text-warn",
    },
    { n: onLeave.length, label: "De férias hoje", cls: "text-accent-strong" },
    { n: upcoming.length, label: "Começam em 30 dias", cls: "text-ink" },
  ];

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Férias"
        subtitle="Períodos de cada pessoa: dias de direito, quanto já tirou, saldo e prazo. O app avisa a gestão 60, 30 e 7 dias antes do prazo e se vencer com saldo."
      />

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((s) => (
          <div
            key={s.label}
            className="rounded-3xl border border-line bg-surface p-4 shadow-card"
          >
            <p
              className={cx(
                "num text-[28px] leading-none font-bold",
                s.n ? s.cls : "text-ink-3",
              )}
            >
              {s.n}
            </p>
            <p className="mt-1.5 text-[13px] text-ink-2">{s.label}</p>
          </div>
        ))}
      </div>

      {(onLeave.length > 0 || upcoming.length > 0) && (
        <div className="mb-6 rounded-3xl border border-line bg-surface p-4 text-[14px] shadow-card">
          {onLeave.length > 0 && (
            <p>
              <span className="font-semibold">De férias agora:</span>{" "}
              {onLeave
                .map(
                  (p) =>
                    `${p.name.split(" ")[0]} (volta ${br(nextDay(p.onLeave!.endsOn))})`,
                )
                .join(" · ")}
            </p>
          )}
          {upcoming.length > 0 && (
            <p className={onLeave.length ? "mt-1" : ""}>
              <span className="font-semibold">Próximas:</span>{" "}
              {upcoming
                .map(
                  (p) =>
                    `${p.name.split(" ")[0]} ${br(p.next!.startsOn).slice(0, 5)}–${br(p.next!.endsOn).slice(0, 5)}`,
                )
                .join(" · ")}
            </p>
          )}
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <p className="text-[13px] text-ink-3">Entram as consultoras. Adicione ou tire quem quiser: os períodos cadastrados ficam guardados.</p>
        {candidates.length > 0 && <AddPersonForm people={candidates.map((c) => ({ id: c.id, label: `${c.name} · ${ROLE_LABEL[c.role] ?? c.role}` }))} />}
      </div>
      {people.length === 0 ? (
        <Empty title="Ninguém na lista">Use “Adicionar pessoa” para incluir alguém.</Empty>
      ) : (
        <ul className="space-y-3">
          {people.map((p) => (
            <Person key={p.id} p={p} today={today} />
          ))}
        </ul>
      )}
    </div>
  );
}

const nextDay = (k: string) => {
  const d = new Date(`${k}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

function Person({ p, today }: { p: VacationPerson; today: string }) {
  const last = p.periods.at(-1);
  // próximo período sugerido: o dia seguinte ao fim do último
  const suggested = last ? nextDay(last.endsOn) : undefined;
  const open = p.worst === "overdue" || p.worst === "due_soon";
  return (
    <li>
      <details
        open={open}
        className="group rounded-3xl border border-line bg-surface shadow-card"
      >
        <summary className="flex min-h-16 cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-5 py-3">
          <span>
            <span className="block text-[16px] font-bold">
              {p.name}
              {!p.active && (
                <span className="ml-2 text-[12px] font-semibold text-ink-3">
                  (desativada)
                </span>
              )}
            </span>
            <span className="text-[13px] text-ink-3">
              {ROLE_LABEL[p.role] ?? p.role}
              {p.onLeave
                ? ` · de férias até ${br(p.onLeave.endsOn)}`
                : p.next
                  ? ` · férias marcadas ${br(p.next.startsOn)}`
                  : ""}
            </span>
          </span>
          <span className="flex flex-wrap items-center gap-2">
            {p.periods.length === 0 ? (
              <Badge>Sem períodos cadastrados</Badge>
            ) : (
              <>
                <span className="num text-[14px] font-semibold">
                  Saldo {plural(p.balance, "dia")}
                </span>
                {p.worst && p.worst !== "done" && (
                  <Badge tone={TONE[p.worst]} dot>
                    {VACATION_STATUS_LABEL[p.worst]}
                  </Badge>
                )}
              </>
            )}
            <span
              aria-hidden
              className="text-ink-3 transition group-open:rotate-90"
            >
              ›
            </span>
          </span>
        </summary>
        <div className="border-t border-line px-5 py-4">
          {p.periods.length > 0 && (
            <ul className="mb-4 space-y-3">
              {[...p.periods].reverse().map((x) => (
                <li key={x.id} className="rounded-2xl border border-line p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold">
                        Período {br(x.startsOn)} a {br(x.endsOn)}
                      </p>
                      <p className="text-[13px] text-ink-3">
                        {deadlineText(x)}
                        {x.note ? ` · ${x.note}` : ""}
                      </p>
                    </div>
                    <Badge tone={TONE[x.status]} dot>
                      {VACATION_STATUS_LABEL[x.status]}
                    </Badge>
                  </div>
                  <dl className="mt-3 grid grid-cols-4 gap-2 text-center">
                    {[
                      ["Direito", x.days],
                      ["Tirou", x.taken],
                      ["Marcado", x.scheduled],
                      ["Saldo", x.balance],
                    ].map(([k, v]) => (
                      <div key={k} className="rounded-xl bg-surface-2 py-2">
                        <dt className="text-[12px] text-ink-3">{k}</dt>
                        <dd
                          className={cx(
                            "num text-[18px] font-bold",
                            k === "Saldo" &&
                              x.status === "overdue" &&
                              "text-bad",
                            k === "Saldo" &&
                              x.status === "due_soon" &&
                              "text-warn",
                          )}
                        >
                          {v}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {x.leaves.length > 0 && (
                    <ul className="mt-3 space-y-1.5">
                      {x.leaves.map((l) => (
                        <li
                          key={l.id}
                          className="flex flex-wrap items-center justify-between gap-2 text-[14px]"
                        >
                          <span>
                            {br(l.startsOn)} a {br(l.endsOn)} ·{" "}
                            <span className="num font-semibold">
                              {plural(l.days, "dia")}
                            </span>
                            {l.upcoming && (
                              <span className="ml-1.5 text-[12px] font-semibold text-accent-strong">
                                marcado
                              </span>
                            )}
                            {l.startsOn <= today && l.endsOn >= today && (
                              <span className="ml-1.5 text-[12px] font-semibold text-good">
                                em curso
                              </span>
                            )}
                            {l.note && (
                              <span className="text-ink-3"> · {l.note}</span>
                            )}
                          </span>
                          <InlineAction
                            action={deleteVacationLeaveAction}
                            fields={{ leaveId: l.id }}
                            label="Remover"
                            confirm={`Remover as férias de ${br(l.startsOn)} a ${br(l.endsOn)}?`}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                  {x.balance > 0 && (
                    <LeaveForm periodId={x.id} balance={x.balance} />
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <PeriodEditForm
                      periodId={x.id}
                      deadlineOn={x.deadlineOn}
                      days={x.days}
                      note={x.note}
                    />
                    <InlineAction
                      action={deleteVacationPeriodAction}
                      fields={{ periodId: x.id }}
                      label="Excluir período"
                      variant="secondary"
                      confirm={`Excluir o período ${br(x.startsOn)} a ${br(x.endsOn)}${x.leaves.length ? " e as férias registradas nele" : ""}?`}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <PeriodForm userId={p.id} suggestedStart={suggested} />
          {!last && (
            <p className="mt-2 text-[12px] text-ink-3">
              Dica: use a data de admissão como início do 1º período. O fim (12
              meses) e o prazo (12 meses depois) são calculados sozinhos.
            </p>
          )}
          <div className="mt-4 border-t border-line pt-3">
            <InlineAction
              action={setVacationListedAction}
              fields={{ userId: p.id, listed: "0" }}
              label="Tirar da lista"
              confirm={`Tirar ${p.name.split(" ")[0]} da lista de férias? ${p.periods.length ? "Os períodos cadastrados ficam guardados e voltam se ela for adicionada de novo." : ""}`}
            />
          </div>
        </div>
      </details>
    </li>
  );
}
