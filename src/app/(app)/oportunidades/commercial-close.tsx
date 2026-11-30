"use client";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Input } from "@/components/ui";
import { commercialCloseAction } from "@/app/actions/commercial";

/** Gestão: data em que o mês fechou (os contratos assinados até ela contam no mês). */
export function CommercialCloseForm({ month, label, closesOn }: { month: string; label: string; closesOn: string | null }) {
  return (
    <ActionForm action={commercialCloseAction} className="mb-4 flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface-2 p-3">
      {(s) => (
        <>
          <input type="hidden" name="month" value={month} />
          <label className="block">
            <span className="mb-1 block text-[13px] font-semibold">
              Fechamento de <span className="capitalize">{label}</span>
            </span>
            <Input name="closesOn" type="date" required defaultValue={closesOn ?? ""} aria-invalid={!!s.fieldErrors?.closesOn} className="min-h-11" />
          </label>
          <SubmitButton className="min-h-11">{closesOn ? "Corrigir" : "Salvar"}</SubmitButton>
          <p className="basis-full text-[12px] text-ink-3">
            {s.fieldErrors?.closesOn ? <span className="font-semibold text-bad">{s.fieldErrors.closesOn}</span> : closesOn ? "Tudo o que foi assinado até essa data conta neste mês (no painel, no Andamento e por consultora)." : "Informe o dia em que o mês fechou (ex.: 05 do mês seguinte): tudo o que foi assinado até ele passa a contar neste mês. Sem data, vale o mês do calendário."}
          </p>
        </>
      )}
    </ActionForm>
  );
}
