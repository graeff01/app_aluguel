"use client";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Input } from "@/components/ui";
import { contractValueAction, signedDateAction } from "@/app/actions/visits";

/** Gestão corrige a data do contrato (o mês em que o fechamento conta), sem mexer na etapa. */
export function SignedDateForm({ oppId, current, today }: { oppId: string; current: string | null; today: string }) {
  return (
    <ActionForm action={signedDateAction} className="flex max-w-2xl flex-wrap items-end gap-3 rounded-3xl border border-line bg-surface p-4 shadow-card">
      {(s) => (
        <>
          <input type="hidden" name="oppId" value={oppId} />
          <label className="block">
            <span className="mb-1 block text-[13px] font-semibold">Data real da assinatura</span>
            <Input name="signedAt" type="date" required max={today} defaultValue={current ?? ""} aria-invalid={!!s.fieldErrors?.signedAt} className="min-h-11" />
          </label>
          <label className="block min-w-48 flex-1">
            <span className="mb-1 block text-[13px] font-semibold">
              Motivo <span className="font-normal text-ink-3">(opcional)</span>
            </span>
            <Input name="note" maxLength={300} placeholder="Ex.: assinou em 03/11, foi lançado com a data da atualização" className="min-h-11" />
          </label>
          <SubmitButton className="min-h-11">Corrigir data</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}

/** Consultora do negócio ou gestão corrige o valor fechado da locação (VGL). */
export function ContractValueForm({ oppId, current }: { oppId: string; current: number | null }) {
  const initial = current != null ? (current / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "";
  return (
    <ActionForm action={contractValueAction} className="flex max-w-2xl flex-wrap items-end gap-3 rounded-3xl border border-line bg-surface p-4 shadow-card">
      {(s) => (
        <>
          <input type="hidden" name="oppId" value={oppId} />
          <label className="block">
            <span className="mb-1 block text-[13px] font-semibold">Valor fechado (R$)</span>
            <Input name="value" inputMode="decimal" required placeholder="2.300,00" defaultValue={initial} aria-invalid={!!s.fieldErrors?.value} className="min-h-11 w-40" />
          </label>
          <label className="block min-w-48 flex-1">
            <span className="mb-1 block text-[13px] font-semibold">
              Motivo <span className="font-normal text-ink-3">(opcional)</span>
            </span>
            <Input name="note" maxLength={300} placeholder="Ex.: proprietário deu desconto na assinatura" className="min-h-11" />
          </label>
          <SubmitButton className="min-h-11">Salvar valor</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
