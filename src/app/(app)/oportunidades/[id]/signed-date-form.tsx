"use client";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Input } from "@/components/ui";
import { signedDateAction } from "@/app/actions/visits";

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
