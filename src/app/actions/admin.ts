"use server";
import { setLeaveDate } from "@/server/team-exit";
import { GOOGLE_EVENT_COLORS } from "@/lib/event-colors";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { runAction, str, type ActionState } from "@/lib/action";
import { getSettings } from "@/lib/settings";
import { REASON_KINDS, REASON_USAGE, reasonUsage } from "@/lib/reasons";
import { assert, canManageIntegration, canManageReasons, canManageSettings, canManageUser, isAdmin } from "@/lib/authz";
import { AppError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { normalizeEmail, normalizeText } from "@/lib/text";
import { randomToken, sha256 } from "@/lib/crypto";
import { hashPassword, passwordProblem } from "@/lib/password";
import { env } from "@/lib/env";
import { dateOnlyFromKey, isDayKey } from "@/lib/time";
import type { PatternKind, ReasonKind, Role } from "@/generated/prisma/enums";
import { authorizedClient, realCalendarApi, revokeToken } from "@/server/sync/google";
import { DETAIL_ROLES } from "@/server/sync/types";
import { requestManualSync } from "@/server/sync/runner";
import { createDemoData, removeDemoData } from "@/server/demo";
import { backupConfig, runBackup } from "@/server/backup";
import { wipeTestData } from "@/server/wipe";
import { hitRateLimit } from "@/lib/ratelimit";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ROLES: Role[] = ["ADMIN", "MANAGER", "CONSULTANT", "PRE_SERVICE", "MARKETING", "CAPTURE"];

async function issueResetLink(userId: string, actorId: string) {
  const token = randomToken(32);
  await db.passwordResetToken.create({ data: { id: sha256(token), userId, expiresAt: new Date(Date.now() + 24 * 3600_000), createdById: actorId } });
  return `${env.appUrl}/redefinir-senha/${token}`;
}

function done(s: ActionState) {
  if (s.ok) revalidatePath("/", "layout");
  return s;
}

// ─────────── Usuários ───────────

export async function createUserAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      const role = str(fd, "role") as Role;
      if (!ROLES.includes(role)) throw new AppError("VALIDATION", "Papel inválido.");
      assert(canManageUser(actor, role), "Você não pode criar usuários com este papel.");
      const name = str(fd, "name").trim();
      const email = normalizeEmail(str(fd, "email"));
      if (!name) throw new AppError("VALIDATION", "Informe o nome.", { name: "Obrigatório." });
      if (!EMAIL_RE.test(email)) throw new AppError("VALIDATION", "E-mail inválido.", { email: "E-mail inválido." });
      const existing = await db.user.findUnique({ where: { email } });
      if (existing?.active) throw new AppError("VALIDATION", "Já existe usuário ativo com este e-mail.", { email: "Já cadastrado." });
      // e-mail de alguém desativado: reativa a MESMA conta (histórico preservado) em vez de recusar
      if (existing) assert(canManageUser(actor, existing.role), "Você não pode reativar este usuário.");
      const aliases = str(fd, "aliases")
        .split(/[\s,;]+/)
        .map(normalizeEmail)
        .filter(Boolean);
      for (const a of aliases) if (!EMAIL_RE.test(a)) throw new AppError("VALIDATION", `E-mail da agenda inválido: ${a}`);
      const clash = await db.userEmailAlias.findFirst({ where: { email: { in: aliases }, userId: existing ? { not: existing.id } : undefined }, include: { user: { select: { active: true } } } });
      if (clash?.user.active) throw new AppError("VALIDATION", `O e-mail ${clash.email} já está vinculado a outro usuário.`);
      const temp = str(fd, "tempPassword");
      if (temp) {
        const problem = passwordProblem(temp);
        if (problem) throw new AppError("VALIDATION", problem, { tempPassword: problem });
      }
      const user = await db.$transaction(async (tx) => {
        // e-mails da agenda que estavam com pessoas desativadas passam para esta pessoa
        await tx.userEmailAlias.deleteMany({ where: { email: { in: aliases }, user: { active: false }, ...(existing ? { userId: { not: existing.id } } : {}) } });
        if (existing) {
          const have = new Set((await tx.userEmailAlias.findMany({ where: { userId: existing.id } })).map((a) => a.email));
          const u = await tx.user.update({
            where: { id: existing.id },
            data: {
              name,
              role,
              active: true,
              deactivatedAt: null,
              onboardedAt: null, // guia de primeiro acesso de novo
              ...(temp ? { passwordHash: await hashPassword(temp), mustChangePassword: true } : {}),
              aliases: { create: aliases.filter((e) => !have.has(e)).map((e) => ({ email: e })) },
            },
          });
          await audit(tx, { actorId: actor.id, action: "user.reactivated", entityType: "User", entityId: u.id, changes: { role, aliases } });
          return u;
        }
        const u = await tx.user.create({
          data: {
            name,
            email,
            role,
            ...(temp ? { passwordHash: await hashPassword(temp), mustChangePassword: true } : {}),
            aliases: { create: aliases.map((e) => ({ email: e })) },
          },
        });
        await audit(tx, { actorId: actor.id, action: "user.created", entityType: "User", entityId: u.id, changes: { role, aliases } });
        return u;
      });
      const verb = existing ? "Conta reativada (histórico preservado)" : "Usuário criado";
      if (temp) return `${verb} com senha provisória. No primeiro acesso será obrigatório definir uma senha pessoal.`;
      if (existing?.passwordHash && !temp) return `${verb}. A pessoa entra com a senha que já tinha (ou com Google).`;
      const link = await issueResetLink(user.id, actor.id);
      return `${verb}. Envie este link para a pessoa definir a senha (vale 24 h, uso único): ${link}`;
    }),
  );
}

export async function updateUserAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      const id = str(fd, "userId");
      const target = await db.user.findUnique({ where: { id } });
      if (!target) throw new AppError("NOT_FOUND", "Usuário não encontrado.");
      assert(canManageUser(actor, target.role));
      const role = (str(fd, "role") || target.role) as Role;
      if (!ROLES.includes(role)) throw new AppError("VALIDATION", "Papel inválido.");
      assert(canManageUser(actor, role), "Você não pode atribuir este papel.");
      const active = str(fd, "active") === "1";
      const name = str(fd, "name").trim() || target.name;
      if (id === actor.id && (!active || role !== target.role)) throw new AppError("VALIDATION", "Você não pode desativar nem alterar o próprio papel.");
      if (target.role === "ADMIN" && (role !== "ADMIN" || !active)) {
        const admins = await db.user.count({ where: { role: "ADMIN", active: true, id: { not: id } } });
        if (admins === 0) throw new AppError("VALIDATION", "É preciso manter ao menos um administrador ativo.");
      }
      await db.$transaction(async (tx) => {
        await tx.user.update({ where: { id }, data: { name, role, active, deactivatedAt: active ? null : (target.deactivatedAt ?? new Date()) } });
        // desativar revoga acesso imediatamente; histórico é preservado
        if (!active) await tx.session.deleteMany({ where: { userId: id } });
        await audit(tx, { actorId: actor.id, action: "user.updated", entityType: "User", entityId: id, changes: { name, role, active } });
      });
      if (!active && target.active) redirect("/config/usuarios?desativado=1"); // sai da lista na hora
      return active ? "Usuário atualizado." : "Usuário desativado. Sessões encerradas; histórico preservado.";
    }),
  );
}

export async function resetLinkAction(_: ActionState, fd: FormData) {
  return runAction(async (actor) => {
    const target = await db.user.findUnique({ where: { id: str(fd, "userId") } });
    if (!target) throw new AppError("NOT_FOUND", "Usuário não encontrado.");
    assert(canManageUser(actor, target.role));
    if (!target.active) throw new AppError("VALIDATION", "Usuário desativado.");
    const link = await issueResetLink(target.id, actor.id);
    await db.$transaction((tx) => audit(tx, { actorId: actor.id, action: "user.reset_link_issued", entityType: "User", entityId: target.id }));
    return `Link de redefinição (24 h, uso único): ${link}`;
  });
}

export async function addAliasAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      const target = await db.user.findUnique({ where: { id: str(fd, "userId") } });
      if (!target) throw new AppError("NOT_FOUND", "Usuário não encontrado.");
      assert(canManageUser(actor, target.role));
      const email = normalizeEmail(str(fd, "email"));
      if (!EMAIL_RE.test(email)) throw new AppError("VALIDATION", "E-mail inválido.", { email: "E-mail inválido." });
      const exists = await db.userEmailAlias.findUnique({ where: { email } });
      if (exists) throw new AppError("VALIDATION", exists.userId === target.id ? "E-mail já vinculado." : "Este e-mail já está vinculado a outro usuário.");
      await db.$transaction(async (tx) => {
        await tx.userEmailAlias.create({ data: { userId: target.id, email } });
        await audit(tx, { actorId: actor.id, action: "alias.added", entityType: "User", entityId: target.id, changes: { email } });
      });
      return "E-mail vinculado. Novas sincronizações usarão este mapeamento (atribuições já feitas não mudam).";
    }),
  );
}

export async function removeAliasAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      const alias = await db.userEmailAlias.findUnique({ where: { id: str(fd, "aliasId") }, include: { user: true } });
      if (!alias) throw new AppError("NOT_FOUND", "Não encontrado.");
      assert(canManageUser(actor, alias.user.role));
      await db.$transaction(async (tx) => {
        await tx.userEmailAlias.delete({ where: { id: alias.id } });
        await audit(tx, { actorId: actor.id, action: "alias.removed", entityType: "User", entityId: alias.userId, changes: { email: alias.email } });
      });
      return "E-mail removido.";
    }),
  );
}

// ─────────── Motivos ───────────

export async function reasonAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      assert(canManageReasons(actor));
      const op = str(fd, "op");
      if (op === "create") {
        const kind = str(fd, "kind") as ReasonKind;
        const label = str(fd, "label").trim();
        if (!REASON_KINDS.includes(kind) || !label) throw new AppError("VALIDATION", "Informe o nome.");
        const max = await db.reason.aggregate({ where: { kind }, _max: { sortOrder: true } });
        try {
          await db.reason.create({ data: { kind, label, sortOrder: (max._max.sortOrder ?? 0) + 1 } });
        } catch {
          throw new AppError("VALIDATION", "Já existe um motivo com este nome.");
        }
        return "Motivo criado.";
      }
      const reason = await db.reason.findUnique({ where: { id: str(fd, "reasonId") }, include: { _count: { select: REASON_USAGE } } });
      if (!reason) throw new AppError("NOT_FOUND", "Motivo não encontrado.");
      if (op === "toggle") {
        await db.reason.update({ where: { id: reason.id }, data: { active: !reason.active } });
        return reason.active ? "Motivo desativado (registros antigos preservados)." : "Motivo reativado.";
      }
      if (op === "rename") {
        const label = str(fd, "label").trim();
        if (!label) throw new AppError("VALIDATION", "Informe o nome.");
        await db.reason.update({ where: { id: reason.id }, data: { label } });
        return "Motivo renomeado.";
      }
      if (op === "delete") {
        if (reasonUsage(reason._count) > 0) throw new AppError("VALIDATION", "Motivo já usado: desative em vez de excluir.");
        await db.reason.delete({ where: { id: reason.id } });
        return "Motivo excluído.";
      }
      if (op === "up" || op === "down") {
        const list = await db.reason.findMany({ where: { kind: reason.kind }, orderBy: { sortOrder: "asc" } });
        const i = list.findIndex((r) => r.id === reason.id);
        const j = op === "up" ? i - 1 : i + 1;
        if (j < 0 || j >= list.length) return "Ok.";
        const ids = list.map((r) => r.id);
        [ids[i], ids[j]] = [ids[j], ids[i]];
        await db.$transaction(ids.map((rid, k) => db.reason.update({ where: { id: rid }, data: { sortOrder: k } })));
        return "Ordem atualizada.";
      }
      throw new AppError("VALIDATION", "Operação inválida.");
    }),
  );
}

// ─────────── Padrões de eventos ───────────

export async function patternAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      assert(canManageSettings(actor));
      const op = str(fd, "op");
      if (op === "create") {
        const kind = str(fd, "kind") as PatternKind;
        const pattern = normalizeText(str(fd, "pattern"));
        if (!["VISIT_PREFIX", "EXCLUDE", "AMBIGUOUS"].includes(kind) || pattern.length < 2) throw new AppError("VALIDATION", "Informe o padrão.");
        await db.eventPattern.upsert({ where: { kind_pattern: { kind, pattern } }, update: { active: true }, create: { kind, pattern, label: str(fd, "label") || null } });
        await db.$transaction((tx) => audit(tx, { actorId: actor.id, action: "pattern.created", entityType: "EventPattern", entityId: pattern, changes: { kind } }));
        return "Padrão salvo. Vale para eventos sincronizados a partir de agora; use “sincronização completa” no diagnóstico para reavaliar a janela.";
      }
      const p = await db.eventPattern.findUnique({ where: { id: str(fd, "patternId") } });
      if (!p) throw new AppError("NOT_FOUND", "Padrão não encontrado.");
      if (op === "toggle") await db.eventPattern.update({ where: { id: p.id }, data: { active: !p.active } });
      else if (op === "delete") await db.eventPattern.delete({ where: { id: p.id } });
      await db.$transaction((tx) => audit(tx, { actorId: actor.id, action: `pattern.${op}`, entityType: "EventPattern", entityId: p.id }));
      return "Padrão atualizado.";
    }),
  );
}

// ─────────── Regras e aplicativo ───────────

function luminance(hex: string) {
  const c = hex.replace("#", "").match(/../g)!.map((h) => parseInt(h, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export async function settingsAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      assert(canManageSettings(actor));
      const color = str(fd, "primaryColor").toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(color)) throw new AppError("VALIDATION", "Cor inválida.", { primaryColor: "Use o formato #RRGGBB." });
      // a cor é só destaque (botões principais são grafite): valida apenas quando trocada, com mínimo para texto em negrito
      const current = (await db.appSettings.findUniqueOrThrow({ where: { id: 1 } })).primaryColor.toLowerCase();
      const contrast = 1.05 / (luminance(color) + 0.05);
      if (color !== current && contrast < 2.5) throw new AppError("VALIDATION", "Cor muito clara: o texto branco sobre ela ficaria ilegível.", { primaryColor: `Contraste ${contrast.toFixed(1)}:1 — mínimo 2,5:1.` });
      const int = (k: string, min: number, max: number) => {
        const n = Number(str(fd, k));
        if (!Number.isInteger(n) || n < min || n > max) throw new AppError("VALIDATION", `Valor inválido em ${k}.`, { [k]: `Entre ${min} e ${max}.` });
        return n;
      };
      const start = str(fd, "resultsStartDate");
      if (!isDayKey(start)) throw new AppError("VALIDATION", "Data inválida.", { resultsStartDate: "Data inválida." });
      const data = {
        productName: str(fd, "productName").trim().slice(0, 60) || "Visitas Locação",
        primaryColor: color,
        syncIntervalMinutes: int("syncIntervalMinutes", 1, 120),
        syncPastDays: int("syncPastDays", 1, 365),
        syncFutureDays: int("syncFutureDays", 7, 365),
        manualSyncMinSeconds: int("manualSyncMinSeconds", 10, 3600),
        noteMaxLength: int("noteMaxLength", 200, 5000),
        resultsStartDate: dateOnlyFromKey(start),
        consultantCanUpdateOpp: str(fd, "consultantCanUpdateOpp") === "1",
        consultantCanCreateVisit: str(fd, "consultantCanCreateVisit") === "1",
        consultantCanCorrectData: str(fd, "consultantCanCorrectData") === "1",
        remindersEnabled: str(fd, "remindersEnabled") === "1",
        reminderHour: int("reminderHour", 6, 20),
        upcomingReminderMinutes: int("upcomingReminderMinutes", 0, 240),
        resultPromptEnabled: str(fd, "resultPromptEnabled") === "1",
        resultReminderHours: int("resultReminderHours", 0, 12),
        managerAlertHours: int("managerAlertHours", 0, 72),
        cancelAfterHour: int("cancelAfterHour", 0, 23),
        preAnalysisRetentionDays: int("preAnalysisRetentionDays", 7, 365),
        docLinksEnabled: str(fd, "docLinksEnabled") === "1",
        consultantEventColor: GOOGLE_EVENT_COLORS[str(fd, "consultantEventColor")] ? str(fd, "consultantEventColor") : "",
        confirmMessage: (() => {
          const t = str(fd, "confirmMessage").trim().slice(0, 600);
          if (t.length < 10) throw new AppError("VALIDATION", "Escreva a mensagem de confirmação.", { confirmMessage: "Muito curta." });
          return t;
        })(),
        ...Object.fromEntries(
          (["msgAfterPositive", "msgAfterUndecided", "msgAfterNegative", "msgAfterNoShow"] as const).map((k) => {
            const t = str(fd, k).trim().slice(0, 800);
            if (t.length < 10) throw new AppError("VALIDATION", "Escreva as mensagens de depois da visita.", { [k]: "Muito curta." });
            return [k, t];
          }),
        ),
        calendarCcEmails: (() => {
          const list = str(fd, "calendarCcEmails").split(/[\s,;]+/).map(normalizeEmail).filter(Boolean);
          for (const e of list) if (!EMAIL_RE.test(e)) throw new AppError("VALIDATION", `E-mail inválido: ${e}`, { calendarCcEmails: "Confira os e-mails." });
          return [...new Set(list)].join(", ").slice(0, 500);
        })(),
        retentionMonths: int("retentionMonths", 0, 120),
        privacyContact: str(fd, "privacyContact").trim().slice(0, 120),
        coverageGoal: int("coverageGoal", 50, 100),
        staleOpportunityDays: int("staleOpportunityDays", 2, 60),
        propertyUrlTemplate: (() => {
          const t = str(fd, "propertyUrlTemplate").trim();
          if (!/^https:\/\/[^\s]+$/.test(t) || !t.includes("{codigo}")) throw new AppError("VALIDATION", "Link do imóvel inválido.", { propertyUrlTemplate: "Use um endereço https com {codigo}." });
          return t;
        })(),
      };
      const before = await db.appSettings.findUniqueOrThrow({ where: { id: 1 } });
      await db.$transaction(async (tx) => {
        await tx.appSettings.update({ where: { id: 1 }, data });
        // novo link de imóvel: refaz as pré-visualizações
        if (before.propertyUrlTemplate !== data.propertyUrlTemplate) await tx.property.updateMany({ data: { pageCheckedAt: null } });
        await audit(tx, { actorId: actor.id, action: "settings.updated", entityType: "AppSettings", entityId: "1", changes: { ...data, resultsStartDate: start } });
      });
      return "Configurações salvas.";
    }),
  );
}

// ─────────── Google ───────────

export async function selectCalendarAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      assert(canManageIntegration(actor));
      const conn = await db.googleConnection.findFirst({ where: { status: { not: "DISCONNECTED" } }, orderBy: { connectedAt: "desc" } });
      if (!conn) throw new AppError("INVALID_STATE", "Conecte uma conta Google primeiro.");
      const calendarId = str(fd, "calendarId");
      const calendars = await realCalendarApi(await authorizedClient(conn.id)).listCalendars();
      const cal = calendars.find((c) => c.id === calendarId);
      if (!cal) throw new AppError("VALIDATION", "Calendário não encontrado nesta conta.");
      if (!DETAIL_ROLES.has(cal.accessRole)) {
        throw new AppError("VALIDATION", "Esta conta só vê ocupado/livre neste calendário. Peça ao dono da agenda para compartilhar com permissão “Ver todos os detalhes do evento” (ou superior) e tente de novo.");
      }
      await db.$transaction(async (tx) => {
        await tx.googleConnection.update({ where: { id: conn.id }, data: { calendarId: cal.id, calendarSummary: cal.summary, calendarAccessRole: cal.accessRole, statusDetail: null } });
        // novo calendário → sincronização completa (estado anterior desse calendário é reaproveitado se existir)
        await tx.syncState.upsert({ where: { calendarId: cal.id }, update: { syncToken: null }, create: { calendarId: cal.id } });
        await audit(tx, { actorId: actor.id, action: "google.calendar_selected", entityType: "GoogleConnection", entityId: conn.id, changes: { calendarId: cal.id, accessRole: cal.accessRole } });
      });
      await requestManualSync(actor.id);
      return `Calendário “${cal.summary}” selecionado. A primeira sincronização foi solicitada.`;
    }),
  );
}

/** O app do Google saiu do "modo teste" (publicado): a conexão não vence mais, o aviso semanal para. */
export async function googleTestingModeAction(_: ActionState, fd: FormData) {
  return done(
    await runAction(async (actor) => {
      assert(canManageIntegration(actor));
      const on = str(fd, "testing") === "1";
      await getSettings();
      await db.$transaction(async (tx) => {
        await tx.appSettings.update({ where: { id: 1 }, data: { googleTestingMode: on } });
        await audit(tx, { actorId: actor.id, action: "settings.google_testing_mode", entityType: "AppSettings", entityId: "1", changes: { modoTeste: on } });
      });
      return on ? "Modo teste: o app avisa 1 dia antes de a conexão vencer." : "App publicado: a conexão não vence mais e os avisos param.";
    }),
  );
}

export async function disconnectGoogleAction(_: ActionState, _fd: FormData) {
  return done(
    await runAction(async (actor) => {
      assert(canManageIntegration(actor));
      const conns = await db.googleConnection.findMany({ where: { status: { not: "DISCONNECTED" } } });
      for (const c of conns) {
        await revokeToken(c.refreshTokenEnc);
        await db.googleConnection.update({ where: { id: c.id }, data: { status: "DISCONNECTED", refreshTokenEnc: null, accessTokenEnc: null, accessTokenExpiresAt: null } });
      }
      await db.$transaction((tx) => audit(tx, { actorId: actor.id, action: "google.disconnected", entityType: "GoogleConnection", entityId: conns[0]?.id ?? "-" }));
      return "Conta Google desconectada. Registros já feitos continuam disponíveis.";
    }),
  );
}

export async function fullSyncAction(_: ActionState, _fd: FormData) {
  return runAction(async (actor) => {
    assert(isAdmin(actor));
    const conn = await db.googleConnection.findFirst({ where: { status: "CONNECTED", calendarId: { not: null } } });
    if (!conn?.calendarId) throw new AppError("INVALID_STATE", "Integração não configurada.");
    await db.syncState.updateMany({ where: { calendarId: conn.calendarId }, data: { syncToken: null } });
    const r = await requestManualSync(actor.id);
    return r.created ? "Sincronização completa solicitada." : "Já há uma sincronização pendente; a próxima será completa.";
  });
}

export async function tempPasswordAction(_: ActionState, fd: FormData) {
  return runAction(async (actor) => {
    const target = await db.user.findUnique({ where: { id: str(fd, "userId") } });
    if (!target) throw new AppError("NOT_FOUND", "Usuário não encontrado.");
    assert(canManageUser(actor, target.role));
    if (target.id === actor.id) throw new AppError("VALIDATION", "Use “Perfil e senha” para alterar a sua própria senha.");
    const temp = str(fd, "tempPassword");
    const problem = passwordProblem(temp);
    if (problem) throw new AppError("VALIDATION", problem, { tempPassword: problem });
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: target.id }, data: { passwordHash: await hashPassword(temp), mustChangePassword: true } });
      await tx.session.deleteMany({ where: { userId: target.id } });
      await audit(tx, { actorId: actor.id, action: "user.temp_password_set", entityType: "User", entityId: target.id });
    });
    return "Senha provisória definida. A pessoa vai criar a própria senha no próximo acesso.";
  });
}

export async function wipeTestDataAction(_: ActionState, fd: FormData) {
  return done(await runAction(async (actor) => {
    const d = await wipeTestData(actor, str(fd, "confirm"));
    return `Dados de teste apagados: ${d.visitas} visitas, ${d.clientes} clientes, ${d.oportunidades} oportunidades. ${d.eventosIgnorados} eventos da agenda ficam ignorados.`;
  }));
}

export async function backupNowAction(_: ActionState, _fd: FormData) {
  return done(await runAction(async (actor) => {
    assert(isAdmin(actor));
    if (!backupConfig()) throw new AppError("INVALID_STATE", "Backup não configurado: faltam as variáveis BACKUP_* no Railway.");
    const rl = await hitRateLimit("backup:manual", 1, 600);
    if (!rl.allowed) throw new AppError("RATE_LIMITED", `Um backup foi feito há pouco. Tente em ${Math.ceil(rl.retryAfterSeconds / 60)} min.`);
    const r = await runBackup({ trigger: "MANUAL" });
    await db.$transaction((tx) => audit(tx, { actorId: actor.id, action: "backup.manual", entityType: "BackupRun", entityId: "-", changes: { ok: "ok" in r ? r.ok : false } }));
    if ("ok" in r && r.ok) return `Backup feito (${(r.sizeBytes / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 0 })} KB, ${r.rows} linhas).`;
    throw new AppError("INVALID_STATE", "O backup falhou. Confira as credenciais do armazenamento.");
  }));
}

export async function endSessionsAction(_: ActionState, fd: FormData) {
  return done(await runAction(async (actor) => {
    const target = await db.user.findUnique({ where: { id: str(fd, "userId") } });
    if (!target) throw new AppError("NOT_FOUND", "Usuário não encontrado.");
    assert(canManageUser(actor, target.role));
    if (target.id === actor.id) throw new AppError("VALIDATION", "Para você mesma, use “Sair de todos os aparelhos” no menu da conta.");
    const n = await db.$transaction(async (tx) => {
      const r = await tx.session.deleteMany({ where: { userId: target.id } });
      await tx.pushSubscription.deleteMany({ where: { userId: target.id } });
      await audit(tx, { actorId: actor.id, action: "user.sessions_ended", entityType: "User", entityId: target.id, changes: { sessoes: r.count } });
      return r.count;
    });
    return n ? `Acessos encerrados em ${n} aparelho${n === 1 ? "" : "s"}. A pessoa precisa entrar de novo.` : "Não havia acessos abertos.";
  }));
}

export async function setAwayAction(_: ActionState, fd: FormData) {
  return done(await runAction(async (actor) => {
    const target = await db.user.findUnique({ where: { id: str(fd, "userId") } });
    if (!target) throw new AppError("NOT_FOUND", "Usuário não encontrado.");
    assert(canManageUser(actor, target.role));
    const raw = str(fd, "awayUntil");
    if (raw && !isDayKey(raw)) throw new AppError("VALIDATION", "Data inválida.", { awayUntil: "Data inválida." });
    const reason = ["Folga", "Férias", "Atestado"].includes(str(fd, "awayReason")) ? str(fd, "awayReason") : null;
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: target.id }, data: { awayUntil: raw ? dateOnlyFromKey(raw) : null, awayReason: raw ? reason : null } });
      await audit(tx, { actorId: actor.id, action: "user.away_set", entityType: "User", entityId: target.id, changes: { ate: raw || null, motivo: raw ? reason : null } });
    });
    return raw ? `${reason ?? "Ausente"} até ${raw.split("-").reverse().join("/")}: o rodízio da pré-análise e da proposta pula ${target.name.split(" ")[0]} e, na volta, não compensa a vez.` : "Ausência removida.";
  }));
}

export async function resetOnboardingAction(_: ActionState, fd: FormData) {
  return done(await runAction(async (actor) => {
    const target = await db.user.findUnique({ where: { id: str(fd, "userId") } });
    if (!target) throw new AppError("NOT_FOUND", "Usuário não encontrado.");
    assert(canManageUser(actor, target.role));
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: target.id }, data: { onboardedAt: null } });
      await audit(tx, { actorId: actor.id, action: "user.onboarding_reset", entityType: "User", entityId: target.id });
    });
    return "O guia aparece de novo no próximo acesso.";
  }));
}

export async function createDemoDataAction(_: ActionState, fd: FormData) {
  return done(await runAction(async (actor) => {
    const n = await createDemoData(actor, str(fd, "consultantId"));
    return `Criadas ${n} visitas de demonstração. Fotos, bairros e mapa completam em alguns minutos.`;
  }));
}

export async function removeDemoDataAction(_: ActionState, _fd: FormData) {
  return done(await runAction(async (actor) => {
    const n = await removeDemoData(actor);
    return n ? `Removidas ${n} visitas de demonstração.` : "Não havia dados de demonstração.";
  }));
}

export async function setLeaveDateAction(_: ActionState, fd: FormData) {
  return done(await runAction(async (actor) => setLeaveDate(actor, str(fd, "userId"), str(fd, "leavesOn"))));
}
