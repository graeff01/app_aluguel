"use server";
import { revalidatePath } from "next/cache";
import { runAction, str, type ActionState } from "@/lib/action";
import { setCommercialClose } from "@/server/commercial-month";

/** Gestão informa a data de fechamento do mês comercial. */
export async function commercialCloseAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const s = await runAction(async (a) => {
    await setCommercialClose(a, str(fd, "month"), str(fd, "closesOn"));
    return "Fechamento salvo: o painel e o Andamento já contam por ele.";
  });
  if (s.ok) {
    revalidatePath("/oportunidades");
    revalidatePath("/painel");
  }
  return s;
}
