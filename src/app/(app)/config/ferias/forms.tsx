"use client";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Input, Select } from "@/components/ui";
import {
  addVacationLeaveAction,
  addVacationPeriodAction,
  setVacationListedAction,
  updateVacationPeriodAction,
} from "@/app/actions/vacations";

const L = ({
  label,
  children,
  hint,
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
}) => (
  <label className="block">
    <span className="mb-1 block text-[13px] font-semibold">
      {label} {hint && <span className="font-normal text-ink-3">{hint}</span>}
    </span>
    {children}
  </label>
);

/** Novo período aquisitivo: só o início é obrigatório (fim = 12 meses; prazo = 12 meses depois do fim; 30 dias). */
export function PeriodForm({
  userId,
  suggestedStart,
}: {
  userId: string;
  suggestedStart?: string;
}) {
  const [more, setMore] = useState(false);
  return (
    <ActionForm
      action={addVacationPeriodAction}
      resetOnSuccess
      className="rounded-2xl border border-dashed border-line-strong bg-surface-2 p-4"
    >
      {(s) => (
        <>
          <p className="mb-3 text-[14px] font-bold">
            Cadastrar período aquisitivo
          </p>
          <input type="hidden" name="userId" value={userId} />
          <div className="grid gap-3 sm:grid-cols-[1fr_0.6fr_2fr]">
            <L label="Início do período">
              <Input
                name="startsOn"
                type="date"
                required
                defaultValue={suggestedStart}
                aria-invalid={!!s.fieldErrors?.startsOn}
              />
            </L>
            <L label="Dias de direito">
              <Input
                name="days"
                inputMode="numeric"
                defaultValue="30"
                aria-invalid={!!s.fieldErrors?.days}
              />
            </L>
            <L label="Observação" hint="(opcional)">
              <Input
                name="note"
                maxLength={300}
                placeholder="Ex.: admissão em 03/02/2025"
              />
            </L>
          </div>
          {more ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <L label="Fim do período" hint="(padrão: 12 meses)">
                <Input
                  name="endsOn"
                  type="date"
                  aria-invalid={!!s.fieldErrors?.endsOn}
                />
              </L>
              <L label="Prazo para tirar" hint="(padrão: 12 meses após o fim)">
                <Input
                  name="deadlineOn"
                  type="date"
                  aria-invalid={!!s.fieldErrors?.deadlineOn}
                />
              </L>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setMore(true)}
              className="press mt-2 text-[12px] font-semibold text-ink-3 underline underline-offset-2"
            >
              Ajustar fim do período ou prazo
            </button>
          )}
          <div className="mt-3">
            <SubmitButton>Cadastrar período</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** Registrar férias (tiradas ou marcadas) dentro do período. */
export function LeaveForm({
  periodId,
  balance,
}: {
  periodId: string;
  balance: number;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const n =
    from && to && to >= from
      ? Math.round((Date.parse(to) - Date.parse(from)) / 86400_000) + 1
      : 0;
  return (
    <ActionForm
      action={addVacationLeaveAction}
      resetOnSuccess
      className="mt-3 rounded-2xl border border-line bg-surface-2 p-3"
    >
      {(s) => (
        <>
          <input type="hidden" name="periodId" value={periodId} />
          <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1.6fr_auto]">
            <L label="Primeiro dia">
              <Input
                name="startsOn"
                type="date"
                required
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                aria-invalid={!!s.fieldErrors?.startsOn}
              />
            </L>
            <L label="Último dia">
              <Input
                name="endsOn"
                type="date"
                required
                min={from || undefined}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                aria-invalid={!!s.fieldErrors?.endsOn}
              />
            </L>
            <L label="Observação" hint="(opcional)">
              <Input
                name="note"
                maxLength={300}
                placeholder="Ex.: 1ª parcela"
              />
            </L>
            <SubmitButton className="min-h-11">Registrar férias</SubmitButton>
          </div>
          <p
            className={`mt-2 text-[12px] ${n > balance ? "font-semibold text-bad" : "text-ink-3"}`}
          >
            {n ? `${n} dia${n === 1 ? "" : "s"} corridos · ` : ""}saldo deste
            período: {balance} dia{balance === 1 ? "" : "s"}
          </p>
        </>
      )}
    </ActionForm>
  );
}

/** Ajustar prazo e dias de direito de um período. */
export function PeriodEditForm({
  periodId,
  deadlineOn,
  days,
  note,
}: {
  periodId: string;
  deadlineOn: string;
  days: number;
  note: string | null;
}) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="press text-[12px] font-semibold text-ink-3 underline underline-offset-2 hover:text-ink"
      >
        Ajustar
      </button>
    );
  return (
    <ActionForm
      action={updateVacationPeriodAction}
      className="mt-3 basis-full rounded-2xl border border-line bg-surface-2 p-3"
    >
      {(s) => (
        <>
          <input type="hidden" name="periodId" value={periodId} />
          <div className="grid items-end gap-3 sm:grid-cols-[1fr_0.6fr_2fr_auto]">
            <L label="Prazo para tirar">
              <Input
                name="deadlineOn"
                type="date"
                required
                defaultValue={deadlineOn}
                aria-invalid={!!s.fieldErrors?.deadlineOn}
              />
            </L>
            <L label="Dias de direito">
              <Input
                name="days"
                inputMode="numeric"
                required
                defaultValue={days}
                aria-invalid={!!s.fieldErrors?.days}
              />
            </L>
            <L label="Observação">
              <Input name="note" maxLength={300} defaultValue={note ?? ""} />
            </L>
            <SubmitButton className="min-h-11" variant="secondary">
              Salvar
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** Gestão adiciona à mão qualquer pessoa da equipe na lista de férias. */
export function AddPersonForm({ people }: { people: { id: string; label: string }[] }) {
  return (
    <ActionForm action={setVacationListedAction} resetOnSuccess className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="listed" value="1" />
      <label className="block">
        <span className="mb-1 block text-[13px] font-semibold">Adicionar pessoa</span>
        <Select name="userId" required defaultValue="" className="min-h-11 min-w-56">
          <option value="" disabled>
            Escolha
          </option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Select>
      </label>
      <SubmitButton className="min-h-11" variant="secondary">
        Adicionar
      </SubmitButton>
    </ActionForm>
  );
}
