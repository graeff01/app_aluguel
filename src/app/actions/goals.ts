"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, str, type ActionState } from "@/lib/action";
import { closeGoalMonth, saveGoalTargets } from "@/server/goals";

/** Metas do ano (12 meses: meta, consultoras e imóveis). */
export async function saveGoalsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const year = Number(str(fd, "year"));
  const s = await runAction(async (a) => {
    await saveGoalTargets(
      a,
      year,
      Array.from({ length: 12 }, (_, i) => ({ month: i + 1, target: str(fd, `t${i + 1}`), consultants: str(fd, `c${i + 1}`), units: str(fd, `u${i + 1}`) })),
    );
    return "Metas salvas.";
  });
  if (s.ok) {
    revalidatePath("/metas");
    redirect(`/metas?ano=${year}&salvo=1`);
  }
  return s;
}

/** Fechamento do mês: realizado e imóveis locados. */
export async function closeGoalMonthAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await runAction(async (a) => {
    await closeGoalMonth(a, Number(str(fd, "year")), Number(str(fd, "month")), { actual: str(fd, "actual"), units: str(fd, "units"), note: str(fd, "note"), closedOn: str(fd, "closedOn") });
    return "Fechamento salvo: os próximos meses foram reajustados.";
  });
  if (s.ok) revalidatePath("/", "layout");
  return s;
}
