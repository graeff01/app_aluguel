import Link from "next/link";
import { notFound } from "next/navigation";
import { requireManager } from "@/lib/require";
import { canManageUser, isAdmin } from "@/lib/authz";
import { db } from "@/lib/db";
import { fmt } from "@/lib/time";
import { ROLE_LABEL } from "@/lib/labels";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { InlineAction } from "@/components/inline-action";
import { Field, Input, PageHeader, Section, Select } from "@/components/ui";
import { addAliasAction, endSessionsAction, removeAliasAction, resetLinkAction, resetOnboardingAction, setAwayAction, setLeaveDateAction, tempPasswordAction, updateUserAction } from "@/app/actions/admin";
import { isAway } from "@/server/pre-analysis";
import { setAftercareAction } from "@/app/actions/proposals";

export const metadata = { title: "Usuário" };

export default async function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireManager();
  const { id } = await params;
  const u = await db.user.findUnique({ where: { id }, include: { aliases: true, _count: { select: { visits: true, sessions: true } } } });
  if (!u) notFound();
  const editable = canManageUser(actor, u.role);
  return (
    <>
      <Link href="/config/usuarios" className="mb-4 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-ink-2 hover:text-ink">
        ← Usuários
      </Link>
      <PageHeader title={u.name} subtitle={`${ROLE_LABEL[u.role]} · ${u.email} · ${u._count.visits} visitas · ${u.active ? (u.leavesOn ? `ativo · último dia ${fmt.date(new Date(u.leavesOn.toISOString().slice(0, 10) + "T15:00:00Z"))}` : "ativo") : `${u.leavesOn ? "saiu da equipe" : "desativado"} em ${u.deactivatedAt ? fmt.date(u.deactivatedAt) : "—"}`}`} />
      {!editable ? (
        <p className="text-ink-2">Somente o administrador pode alterar este usuário.</p>
      ) : (
        <>
          <Section title="Dados e acesso">
            <ActionForm action={updateUserAction} className="max-w-xl rounded-3xl border border-line bg-surface p-5 shadow-card">
              <input type="hidden" name="userId" value={u.id} />
              <Field label="Nome" htmlFor="name">
                <Input id="name" name="name" defaultValue={u.name} />
              </Field>
              <Field label="Papel" htmlFor="role">
                <Select id="role" name="role" defaultValue={u.role} disabled={!isAdmin(actor)}>
                  <option value="CONSULTANT">Consultora</option>
                  <option value="PRE_SERVICE">Pré-atendimento</option>
                  <option value="MARKETING">Marketing</option>
                  <option value="CAPTURE">Captação</option>
                  <option value="MANAGER">Gestora</option>
                  <option value="ADMIN">Administrador(a)</option>
                </Select>
                {!isAdmin(actor) && <input type="hidden" name="role" value={u.role} />}
              </Field>
              <Field label="Acesso" htmlFor="active" hint="Desativar revoga o acesso imediatamente e preserva todo o histórico.">
                <Select id="active" name="active" defaultValue={u.active ? "1" : "0"}>
                  <option value="1">Ativo</option>
                  <option value="0">Desativado</option>
                </Select>
              </Field>
              <SubmitButton>Salvar</SubmitButton>
            </ActionForm>
            {u.active && u.id !== actor.id && (
              <ActionForm action={updateUserAction} confirm={`Desativar ${u.name}? A pessoa perde o acesso na hora e sai da lista (o histórico continua).`} className="mt-3 max-w-xl">
                <input type="hidden" name="userId" value={u.id} />
                <input type="hidden" name="name" value={u.name} />
                <input type="hidden" name="role" value={u.role} />
                <input type="hidden" name="active" value="0" />
                <SubmitButton variant="danger">Desativar usuário</SubmitButton>
              </ActionForm>
            )}
            {u.active && u.id !== actor.id && u._count.sessions > 0 && (
              <ActionForm action={endSessionsAction} confirm={`Encerrar os acessos de ${u.name} em todos os aparelhos? (ex.: perdeu o celular). A conta continua ativa.`} className="mt-3 max-w-xl">
                <input type="hidden" name="userId" value={u.id} />
                <SubmitButton variant="secondary">Encerrar acessos em todos os aparelhos ({u._count.sessions})</SubmitButton>
              </ActionForm>
            )}
          </Section>
          <Section title="E-mails reconhecidos na agenda">
            <div className="max-w-xl rounded-3xl border border-line bg-surface p-5 shadow-card">
              {u.role !== "CONSULTANT" && <p className="mb-3 text-sm text-ink-3">Somente e-mails de consultoras ativas atribuem visitas. Gestora e organizadora convidadas não são consultoras.</p>}
              <ul className="mb-4 space-y-2">
                {u.aliases.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-2">
                    <span className="break-all">{a.email}</span>
                    <InlineAction action={removeAliasAction} fields={{ aliasId: a.id }} label="Remover" variant="danger" confirm="Remover este e-mail do mapeamento?" />
                  </li>
                ))}
                {u.aliases.length === 0 && <li className="text-ink-3">Nenhum e-mail vinculado.</li>}
              </ul>
              <ActionForm action={addAliasAction} resetOnSuccess>
                <input type="hidden" name="userId" value={u.id} />
                <Field label="Adicionar e-mail" htmlFor="alias">
                  <Input id="alias" name="email" type="email" required />
                </Field>
                <SubmitButton variant="secondary">Vincular</SubmitButton>
              </ActionForm>
            </div>
          </Section>
          <Section title="Senha">
            <div className="max-w-xl rounded-3xl border border-line bg-surface p-5 shadow-card">
              <p className="mb-3 text-ink-2">Gere um link de uso único (24 h) e envie à pessoa por um canal seguro.</p>
              <ActionForm action={resetLinkAction}>
                <input type="hidden" name="userId" value={u.id} />
                <SubmitButton variant="secondary">Gerar link de redefinição</SubmitButton>
              </ActionForm>
              <div className="my-5 border-t border-line" />
              <ActionForm action={tempPasswordAction} resetOnSuccess>
                <input type="hidden" name="userId" value={u.id} />
                <Field label="Ou definir senha provisória" htmlFor="tempPassword" hint="A pessoa entra com ela e cria a própria senha no primeiro acesso.">
                  <Input id="tempPassword" name="tempPassword" type="text" autoComplete="off" required minLength={10} />
                </Field>
                <SubmitButton variant="secondary">Definir senha provisória</SubmitButton>
              </ActionForm>
            </div>
          </Section>
          {u.role === "CONSULTANT" && u.active && u.id !== actor.id && (
            <Section title="Saída da equipe">
              <div className="max-w-xl rounded-3xl border border-line bg-surface p-5 shadow-card">
                <p className="mb-3 text-ink-2">
                  {u.leavesOn
                    ? `Último dia: ${u.leavesOn.toISOString().slice(0, 10).split("-").reverse().join("/")}. No dia seguinte ${u.name.split(" ")[0]} sai do rodízio e a conta é desativada.`
                    : "Informe o último dia da consultora na equipe. Até lá tudo segue normal; no dia seguinte ela para de contar a vez no rodízio e a conta é desativada."}
                </p>
                <ActionForm action={setLeaveDateAction} confirm={`Confirmar a data de saída de ${u.name}?`}>
                  <input type="hidden" name="userId" value={u.id} />
                  <div className="flex flex-wrap items-end gap-3">
                    <Field label="Último dia na equipe (inclusive)" htmlFor="leavesOn">
                      <Input id="leavesOn" name="leavesOn" type="date" defaultValue={u.leavesOn ? u.leavesOn.toISOString().slice(0, 10) : ""} />
                    </Field>
                    <SubmitButton variant="secondary" className="mb-5">
                      Salvar
                    </SubmitButton>
                  </div>
                  <p className="text-[12px] text-ink-3">
                    Nada é apagado: visitas, negócios, metas e indicadores dos meses anteriores continuam com o nome dela no painel e nos relatórios. Data que já passou desativa na hora. Deixe em branco e salve para cancelar a saída.
                  </p>
                </ActionForm>
              </div>
            </Section>
          )}
          {u.role === "CONSULTANT" && u.active && (
            <Section title="Ausência (folga, férias, atestado)">
              <div className="max-w-xl rounded-3xl border border-line bg-surface p-5 shadow-card">
                <p className="mb-3 text-ink-2">
                  {u.awayUntil && isAway(u.awayUntil)
                    ? `${u.awayReason ?? "Ausente"} até ${u.awayUntil.toISOString().slice(0, 10).split("-").reverse().join("/")} — o rodízio da pré-análise e da proposta pula ela.`
                    : "Disponível. Marque até quando ela fica fora para o rodízio da pré-análise e da proposta pular a consultora até lá."}
                </p>
                <ActionForm action={setAwayAction}>
                  <input type="hidden" name="userId" value={u.id} />
                  <div className="flex flex-wrap items-end gap-3">
                    <Field label="Motivo" htmlFor="awayReason">
                      <Select id="awayReason" name="awayReason" defaultValue={u.awayReason ?? "Folga"}>
                        <option>Folga</option>
                        <option>Férias</option>
                        <option>Atestado</option>
                      </Select>
                    </Field>
                    <Field label="Ausente até (inclusive)" htmlFor="awayUntil">
                      <Input id="awayUntil" name="awayUntil" type="date" defaultValue={u.awayUntil ? u.awayUntil.toISOString().slice(0, 10) : ""} />
                    </Field>
                    <SubmitButton variant="secondary" className="mb-5">
                      Salvar
                    </SubmitButton>
                  </div>
                  <p className="text-[12px] text-ink-3">
                    Na volta, o rodízio segue alternando normalmente: ela não recebe várias seguidas para &quot;compensar&quot; os dias fora. Deixe a data em branco e salve para remover a ausência.
                  </p>
                </ActionForm>
              </div>
            </Section>
          )}
          {u.role === "CONSULTANT" && u.active && (
            <Section title="Pós-contrato (boas-vindas e indicação)">
              <div className="max-w-xl rounded-3xl border border-line bg-surface p-5 shadow-card">
                <p className="mb-1 text-ink-2">
                  {u.aftercareSince
                    ? `Ligado desde ${fmt.date(u.aftercareSince)}.`
                    : "Desligado."}{" "}
                  Depois de cada contrato assinado, {u.name.split(" ")[0]} recebe dois lembretes que ficam pendentes até ela marcar como feito:
                </p>
                <ul className="mb-4 list-disc space-y-1 pl-5 text-[14px] text-ink-2">
                  <li>5 dias depois da assinatura: contato para saber como está a nova moradia;</li>
                  <li>5 dias depois desse contato: pedir uma indicação (com sugestão de abordagem).</li>
                </ul>
                <ActionForm action={setAftercareAction}>
                  <input type="hidden" name="userId" value={u.id} />
                  <input type="hidden" name="on" value={u.aftercareSince ? "0" : "1"} />
                  <SubmitButton variant={u.aftercareSince ? "secondary" : "primary"}>{u.aftercareSince ? "Desligar pós-contrato" : "Ligar pós-contrato"}</SubmitButton>
                </ActionForm>
                {!u.aftercareSince && <p className="mt-2 text-[12px] text-ink-3">Vale para os contratos assinados a partir do dia em que for ligado.</p>}
              </div>
            </Section>
          )}
          <Section title="Primeiro acesso">
            <div className="max-w-xl rounded-3xl border border-line bg-surface p-5 shadow-card">
              <p className="mb-3 text-ink-2">
                {u.onboardedAt ? `Guia concluído em ${u.onboardedAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}.` : "Ainda não passou pelo guia de primeiro acesso."}
                {u.googleSub ? " Entra com Google." : ""}
              </p>
              {u.onboardedAt && (
                <ActionForm action={resetOnboardingAction}>
                  <input type="hidden" name="userId" value={u.id} />
                  <SubmitButton variant="secondary">Mostrar o guia de novo no próximo acesso</SubmitButton>
                </ActionForm>
              )}
            </div>
          </Section>
        </>
      )}
    </>
  );
}
