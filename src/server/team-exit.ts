/**
 * Saída de consultora da equipe: a gestão informa o último dia. Até esse dia (inclusive) tudo segue normal; a partir
 * do dia seguinte ela sai do rodízio (pré-análise e proposta) e a conta é desativada. Nada é apagado: visitas,
 * negócios, metas e indicadores dos meses anteriores continuam com o nome dela.
 */
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { AppError } from "@/lib/errors";
import { assert, canManageUser, type AuthzActor } from "@/lib/authz";
import { dateOnlyFromKey, dateOnlyKey, dayKey, isDayKey } from "@/lib/time";
import { log } from "@/lib/log";

/** Já passou do último dia? (no dia seguinte ao último dia, sai) */
export function hasLeft(leavesOn: Date | null | undefined, now = new Date()) {
  return !!leavesOn && dateOnlyKey(leavesOn) < dayKey(now);
}

export async function setLeaveDate(actor: AuthzActor, userId: string, raw: string, now = new Date()) {
  const target = await db.user.findUnique({ where: { id: userId } });
  if (!target) throw new AppError("NOT_FOUND", "Usuário não encontrado.");
  assert(canManageUser(actor, target.role));
  if (target.id === actor.id) throw new AppError("VALIDATION", "Você não pode programar a própria saída.");
  if (raw && !isDayKey(raw)) throw new AppError("VALIDATION", "Data inválida.", { leavesOn: "Data inválida." });
  const leavesOn = raw ? dateOnlyFromKey(raw) : null;
  const leftAlready = hasLeft(leavesOn, now);
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: target.id },
      data: {
        leavesOn,
        // data que já passou: desativa agora, com a data de saída como data da desativação
        ...(leftAlready ? { active: false, deactivatedAt: new Date(`${raw}T23:59:00-03:00`) } : {}),
      },
    });
    if (leftAlready) await tx.session.deleteMany({ where: { userId: target.id } });
    await audit(tx, { actorId: actor.id, action: "user.leave_set", entityType: "User", entityId: target.id, changes: { ultimoDia: raw || null, desativada: leftAlready } });
  });
  const first = target.name.split(" ")[0];
  if (!raw) return "Saída removida.";
  const br = raw.split("-").reverse().join("/");
  return leftAlready
    ? `${first} saiu da equipe em ${br}: conta desativada e fora do rodízio. O histórico continua.`
    : `Último dia de ${first}: ${br}. No dia seguinte ela sai do rodízio e a conta é desativada. O histórico continua.`;
}

/** Worker: desativa quem já passou do último dia (uma vez; idempotente). */
export async function applyDueExits(now = new Date()) {
  const due = await db.user.findMany({ where: { active: true, leavesOn: { lt: dateOnlyFromKey(dayKey(now)) } }, select: { id: true, leavesOn: true } });
  for (const u of due) {
    const last = dateOnlyKey(u.leavesOn!);
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: u.id }, data: { active: false, deactivatedAt: new Date(`${last}T23:59:00-03:00`) } });
      await tx.session.deleteMany({ where: { userId: u.id } });
      await audit(tx, { actorId: null, action: "user.left_team", entityType: "User", entityId: u.id, changes: { ultimoDia: last } });
    });
    log.info("user.left_team", { userId: u.id });
  }
  return due.length;
}
