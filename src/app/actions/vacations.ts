"use server";
import { revalidatePath } from "next/cache";
import { runAction, str, type ActionState } from "@/lib/action";
import {
  addVacationLeave,
  addVacationPeriod,
  deleteVacationLeave,
  deleteVacationPeriod,
  updateVacationPeriod,
} from "@/server/vacations";

const done = (s: ActionState) => {
  if (s.ok) revalidatePath("/config/ferias");
  return s;
};

export async function addVacationPeriodAction(
  _: ActionState,
  fd: FormData,
): Promise<ActionState> {
  return done(
    await runAction(async (a) => {
      await addVacationPeriod(a, {
        userId: str(fd, "userId"),
        startsOn: str(fd, "startsOn"),
        endsOn: str(fd, "endsOn"),
        deadlineOn: str(fd, "deadlineOn"),
        days: str(fd, "days"),
        note: str(fd, "note"),
      });
      return "Período cadastrado.";
    }),
  );
}

export async function updateVacationPeriodAction(
  _: ActionState,
  fd: FormData,
): Promise<ActionState> {
  return done(
    await runAction(async (a) => {
      await updateVacationPeriod(a, str(fd, "periodId"), {
        deadlineOn: str(fd, "deadlineOn"),
        days: str(fd, "days"),
        note: str(fd, "note"),
      });
      return "Período atualizado.";
    }),
  );
}

export async function deleteVacationPeriodAction(
  _: ActionState,
  fd: FormData,
): Promise<ActionState> {
  return done(
    await runAction(async (a) => {
      await deleteVacationPeriod(a, str(fd, "periodId"));
      return "Período removido.";
    }),
  );
}

export async function addVacationLeaveAction(
  _: ActionState,
  fd: FormData,
): Promise<ActionState> {
  return done(
    await runAction(async (a) => {
      const l = await addVacationLeave(a, {
        periodId: str(fd, "periodId"),
        startsOn: str(fd, "startsOn"),
        endsOn: str(fd, "endsOn"),
        note: str(fd, "note"),
      });
      return `Férias registradas: ${l.days} dias.`;
    }),
  );
}

export async function deleteVacationLeaveAction(
  _: ActionState,
  fd: FormData,
): Promise<ActionState> {
  return done(
    await runAction(async (a) => {
      await deleteVacationLeave(a, str(fd, "leaveId"));
      return "Férias removidas.";
    }),
  );
}
