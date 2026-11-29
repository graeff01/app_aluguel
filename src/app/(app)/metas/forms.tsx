"use client";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Input } from "@/components/ui";
import { closeGoalMonthAction, saveGoalsAction } from "@/app/actions/goals";

const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const money = (c: number | null | undefined) => (c == null ? "" : (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** Fechamento do mês: realizado (R$), imóveis locados e uma observação. */
export function CloseMonthForm({ year, month, today, initial, compact }: { year: number; month: number; /** YYYY-MM-DD */ today: string; initial?: { actual: number | null; units: number | null; note: string | null; closedOn?: string | null }; compact?: boolean }) {
  const min = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const [open, setOpen] = useState(!compact);
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="press text-[12px] font-semibold text-ink-3 underline underline-offset-2 hover:text-ink">
        Corrigir
      </button>
    );
  return (
    <ActionForm action={closeGoalMonthAction} className={compact ? "mt-3 basis-full rounded-2xl border border-line bg-surface-2 p-3" : ""}>
      {(s) => (
        <>
          <input type="hidden" name="year" value={year} />
          <input type="hidden" name="month" value={month} />
          <div className="grid gap-3 sm:grid-cols-[1.2fr_1.2fr_0.8fr_2fr]">
            <label className="block">
              <span className="mb-1 block text-[13px] font-semibold">Data do fechamento</span>
              <Input name="closedOn" type="date" required min={min} max={today} defaultValue={initial?.closedOn ?? today} aria-invalid={!!s.fieldErrors?.closedOn} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-semibold">Realizado no mês (R$)</span>
              <Input name="actual" inputMode="decimal" required placeholder="Ex.: 32.342,55" defaultValue={money(initial?.actual)} aria-invalid={!!s.fieldErrors?.actual} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-semibold">Imóveis locados</span>
              <Input name="units" inputMode="numeric" placeholder="Ex.: 14" defaultValue={initial?.units ?? ""} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-semibold">
                Observação <span className="font-normal text-ink-3">(opcional)</span>
              </span>
              <Input name="note" maxLength={300} placeholder="Ex.: 2 contratos ficaram para dezembro" defaultValue={initial?.note ?? ""} />
            </label>
          </div>
          {(s.fieldErrors?.actual || s.fieldErrors?.closedOn) && <p className="mt-1 text-[13px] font-semibold text-bad">{s.fieldErrors.actual ?? s.fieldErrors.closedOn}</p>}
          <div className="mt-3 flex gap-2">
            <SubmitButton>Salvar fechamento</SubmitButton>
            {compact && (
              <button type="button" onClick={() => setOpen(false)} className="press min-h-11 rounded-full px-4 text-[14px] font-semibold text-ink-2">
                Voltar
              </button>
            )}
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** Metas do ano: os 12 meses (meta, consultoras e imóveis), como na planilha. */
export function GoalsForm({ year, initial }: { year: number; initial: { month: number; targetCents: number; consultants: number | null; unitsTarget: number | null }[] }) {
  const by = new Map(initial.map((r) => [r.month, r]));
  return (
    <ActionForm action={saveGoalsAction} className="rounded-3xl border border-line bg-surface p-4 shadow-card sm:p-6">
      {() => (
        <>
          <input type="hidden" name="year" value={year} />
          <div className="grid grid-cols-[3rem_1fr_5rem_5rem] items-center gap-x-3 gap-y-2 text-[13px]">
            <span />
            <span className="font-semibold text-ink-3">Meta do mês (R$)</span>
            <span className="font-semibold text-ink-3">Consultoras</span>
            <span className="font-semibold text-ink-3">Imóveis</span>
            {MONTHS.map((m, i) => {
              const r = by.get(i + 1);
              return (
                <div key={m} className="contents">
                  <span className="font-semibold">{m}</span>
                  <Input name={`t${i + 1}`} inputMode="decimal" aria-label={`Meta de ${m}`} placeholder="35.000,00" defaultValue={money(r?.targetCents)} />
                  <Input name={`c${i + 1}`} inputMode="numeric" aria-label={`Consultoras em ${m}`} defaultValue={r?.consultants ?? ""} />
                  <Input name={`u${i + 1}`} inputMode="numeric" aria-label={`Imóveis em ${m}`} defaultValue={r?.unitsTarget ?? ""} />
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-[12px] text-ink-3">Use a meta da planilha (coluna “Redistribuição”). O realizado de cada mês entra no fechamento, depois do dia 5 do mês seguinte.</p>
          <div className="mt-4">
            <SubmitButton>Salvar metas de {year}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
