"use client";
import { ActionForm, FieldError, SubmitButton } from "@/components/action-form";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { startManualSearchAction } from "@/app/actions/client-search";

const ORIGINS = ["Cancelou a visita", "Não compareceu à visita", "Só conversou (ainda sem visita)", "Outro"];

export function ManualSearchForm({ consultants, types }: { consultants: { id: string; name: string }[] | null; types: string[] }) {
  return (
    <ActionForm action={startManualSearchAction} className="rounded-[26px] border border-line bg-surface p-5 shadow-card sm:p-6">
      {(st) => (
        <>
          <div className="grid gap-x-3 sm:grid-cols-2">
            <Field label="Nome do cliente" htmlFor="name" error={st.fieldErrors?.name}>
              <Input id="name" name="name" required maxLength={120} autoComplete="off" />
            </Field>
            <Field label="Telefone" htmlFor="phone" error={st.fieldErrors?.phone} hint="Com DDD. Liga à ficha do cliente, se já existir.">
              <Input id="phone" name="phone" type="tel" inputMode="tel" required placeholder="51 99999-9999" />
            </Field>
            <Field label="Por que está em busca" htmlFor="origin">
              <Select id="origin" name="origin" defaultValue={ORIGINS[0]}>
                {ORIGINS.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </Select>
            </Field>
            {consultants && (
              <Field label="Consultora" htmlFor="consultantId" error={st.fieldErrors?.consultantId}>
                <Select id="consultantId" name="consultantId" required defaultValue="">
                  <option value="" disabled>
                    Escolha
                  </option>
                  {consultants.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Até quanto pode pagar (total)" htmlFor="maxBudget" hint="Aluguel + condomínio + IPTU. Opcional.">
              <Input id="maxBudget" name="maxBudget" inputMode="decimal" placeholder="Ex.: 2.500" />
              <FieldError state={st} name="maxBudget" />
            </Field>
            <Field label="Regiões ou bairros" htmlFor="areas" hint="Separe por vírgula. Opcional.">
              <Input id="areas" name="areas" placeholder="Ex.: Centro, Marechal Rondon" />
            </Field>
            <Field label="Tipo" htmlFor="propertyType">
              <Select id="propertyType" name="propertyType" defaultValue="">
                <option value="">Qualquer</option>
                {types.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Select>
            </Field>
            <Field label="Quartos (mínimo)" htmlFor="bedrooms">
              <Select id="bedrooms" name="bedrooms" defaultValue="">
                <option value="">Tanto faz</option>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}+
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Anotações" htmlFor="note" hint="O que o cliente procura, o que não quer. Não coloque CPF ou documentos.">
            <Textarea id="note" name="note" rows={3} maxLength={1500} />
          </Field>
          <SubmitButton>Adicionar em busca</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
