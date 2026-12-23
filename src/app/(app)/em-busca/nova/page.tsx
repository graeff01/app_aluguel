import { notFound } from "next/navigation";
import { requireActor } from "@/lib/require";
import { hasGlobalView } from "@/lib/authz";
import { db } from "@/lib/db";
import { PROPERTY_TYPES } from "@/server/client-search";
import { PageHeader } from "@/components/ui";
import { BackLink } from "@/components/back-link";
import { ManualSearchForm } from "./form";

export const metadata = { title: "Adicionar cliente em busca" };

export default async function NewSearchPage() {
  const actor = await requireActor();
  const global = hasGlobalView(actor);
  if (!global && actor.role !== "CONSULTANT") notFound();
  const consultants = global ? await db.user.findMany({ where: { role: "CONSULTANT", active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : null;
  return (
    <div className="mx-auto max-w-3xl">
      <BackLink fallback="/em-busca" className="mb-4 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-ink-2 hover:text-ink" />
      <PageHeader title="Adicionar cliente em busca" subtitle="Para o cliente que nem chegou a visitar (cancelou, não veio ou só conversou), mas segue procurando imóvel." />
      <ManualSearchForm consultants={consultants} types={[...PROPERTY_TYPES]} />
    </div>
  );
}
