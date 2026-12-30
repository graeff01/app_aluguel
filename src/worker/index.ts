/**
 * Worker persistente de sincronização (serviço separado no Railway, mesmo código do app).
 * - Intervalo configurável (AppSettings.syncIntervalMinutes, padrão 5 min), lido a cada ciclo.
 * - Atende solicitações manuais enfileiradas (SyncRun QUEUED).
 * - Bloqueio global por advisory lock: várias réplicas não sincronizam ao mesmo tempo.
 * - Backoff após falhas (SyncState.nextAttemptAt). Encerramento gracioso em SIGTERM.
 */
import { backfillPreAnalysisLinks } from "@/server/client-links";
import "dotenv/config";
import { db } from "@/lib/db";
import { log, errorCode } from "@/lib/log";
import { getSettings } from "@/lib/settings";
import { executeRun } from "@/server/sync/runner";
import { sendDailyReminders, sendGoogleExpiryAlerts, sendMonthlyReportNotice, sendOperationalAlerts, sendResultReminders, sendSyncAlerts, sendUpcomingVisitReminders, sendWeeklySummary } from "@/server/reminders";
import { refreshPropertyPreviews } from "@/server/property-preview";
import { captureMissingLeasePhotos } from "@/server/lease-photos";
import { refreshGeocodes } from "@/server/geo";
import { maybeDailyBackup } from "@/server/backup";
import { recordError } from "@/lib/error-tracking";
import { runRetention } from "@/server/privacy";
import { runPreAnalysisRetention } from "@/server/pre-analysis";
import { runDocRequestRetention } from "@/server/doc-requests";
import { runProposalRetention } from "@/server/proposals";
import { runRadarRetention } from "@/server/radar";
import { runAlertRetention } from "@/server/alerts";
import { sendCaptureMorning } from "@/server/capture";
import { flushGooglePending } from "@/server/google-pending";
import { sendGoalClosingReminder } from "@/server/goals";
import { applyDueExits } from "@/server/team-exit";
import { applyVacationAway, sendVacationReminders } from "@/server/vacations";
import { refreshAreaGeocodes } from "@/server/area-geo";
import { crawlSiteInventory } from "@/server/site-inventory";
import { checkVisitListings, watchDemandOnSite } from "@/server/site-watch";

const TICK_MS = Number(process.env.WORKER_TICK_MS ?? 15_000);
const WORKER_ID = process.env.RAILWAY_REPLICA_ID ?? process.env.HOSTNAME ?? "local";
let stopping = false;
let lastReminderCheck = 0;
let lastUpcomingCheck = 0;
let lastPreviewCheck = 0;
let lastPendingFlush = 0;

async function heartbeat(startedAt: Date) {
  await db.workerHeartbeat.upsert({
    where: { id: WORKER_ID },
    update: { beatAt: new Date() },
    create: { id: WORKER_ID, beatAt: new Date(), startedAt, version: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null },
  });
}

/** Execuções RUNNING antigas (worker reiniciado no meio) são marcadas como interrompidas. */
async function recoverInterrupted() {
  const stale = new Date(Date.now() - 30 * 60_000);
  const r = await db.syncRun.updateMany({
    where: { status: "RUNNING", startedAt: { lt: stale } },
    data: { status: "FAILED", finishedAt: new Date(), errorCode: "INTERRUPTED", errorMessage: "Execução interrompida (reinício do worker)." },
  });
  if (r.count) log.warn("worker.recovered_interrupted", { count: r.count });
}

export async function tick() {
  const queued = await db.syncRun.findFirst({ where: { status: "QUEUED" }, orderBy: { createdAt: "asc" } });
  if (queued) {
    await executeRun(queued.id);
    return;
  }
  const conn = await db.googleConnection.findFirst({ where: { status: "CONNECTED", calendarId: { not: null } }, orderBy: { connectedAt: "desc" } });
  if (!conn?.calendarId) return;
  const settings = await getSettings();
  const state = await db.syncState.findUnique({ where: { calendarId: conn.calendarId } });
  const now = Date.now();
  const intervalMs = Math.max(1, settings.syncIntervalMinutes) * 60_000;
  if (state?.nextAttemptAt && state.nextAttemptAt.getTime() > now) return;
  if (state?.lastAttemptAt && now - state.lastAttemptAt.getTime() < intervalMs) return;
  const run = await db.syncRun.create({ data: { trigger: "SCHEDULED", status: "QUEUED" } });
  await executeRun(run.id);
}

async function main() {
  const startedAt = new Date();
  log.info("worker.start", { worker: WORKER_ID, tickMs: TICK_MS });
  await recoverInterrupted();
  while (!stopping) {
    try {
      await heartbeat(startedAt);
      // o que não chegou à agenda Google enquanto ela estava fora: reenvia ANTES de ler a agenda (no máximo 1x/min)
      if (Date.now() - lastPendingFlush > 60_000) {
        lastPendingFlush = Date.now();
        await flushGooglePending().catch((e) => log.error("google_pending.failed", { code: errorCode(e) }));
      }
      await tick();
      if (Date.now() - lastUpcomingCheck > 60_000) {
        lastUpcomingCheck = Date.now();
        await sendUpcomingVisitReminders().catch((e) => log.error("upcoming_reminders.failed", { code: errorCode(e) }));
        await sendResultReminders().catch((e) => log.error("result_reminders.failed", { code: errorCode(e) }));
        await sendSyncAlerts().catch((e) => log.error("sync_alerts.failed", { code: errorCode(e) }));
        await sendGoogleExpiryAlerts().catch((e) => log.error("google_expiry_alerts.failed", { code: errorCode(e) }));
        await sendOperationalAlerts().catch((e) => log.error("operational_alerts.failed", { code: errorCode(e) }));
      }
      if (Date.now() - lastPreviewCheck > 2 * 60_000) {
        lastPreviewCheck = Date.now();
        await refreshPropertyPreviews().catch((e) => log.error("property_preview.failed", { code: errorCode(e) }));
        await refreshGeocodes().catch((e) => log.error("geo.refresh_failed", { code: errorCode(e) }));
        await captureMissingLeasePhotos().catch((e) => log.error("lease_photos.failed", { code: errorCode(e) }));
      }
      if (Date.now() - lastReminderCheck > 10 * 60_000) {
        lastReminderCheck = Date.now();
        await sendDailyReminders().catch((e) => log.error("reminders.failed", { code: errorCode(e) }));
        await sendWeeklySummary().catch((e) => log.error("weekly_summary.failed", { code: errorCode(e) }));
        await runRetention().catch((e) => log.error("retention.failed", { code: errorCode(e) }));
        await runPreAnalysisRetention().catch((e) => log.error("preanalysis_retention.failed", { code: errorCode(e) }));
        await runDocRequestRetention().catch((e) => log.error("docrequest_retention.failed", { code: errorCode(e) }));
        await runProposalRetention().catch((e) => log.error("proposal_retention.failed", { code: errorCode(e) }));
        await runRadarRetention().catch((e) => log.error("radar_retention.failed", { code: errorCode(e) }));
        await runAlertRetention().catch((e) => log.error("alert_retention.failed", { code: errorCode(e) }));
        await sendCaptureMorning().catch((e) => log.error("capture_morning.failed", { code: errorCode(e) }));
        await sendGoalClosingReminder().catch((e) => log.error("goal_reminder.failed", { code: errorCode(e) }));
        await applyDueExits().catch((e) => log.error("team_exit.failed", { code: errorCode(e) }));
        await applyVacationAway().catch((e) => log.error("vacation_away.failed", { code: errorCode(e) }));
        await sendVacationReminders().catch((e) => log.error("vacation_reminders.failed", { code: errorCode(e) }));
        // Mapa de Canoas: nossos imóveis no site (uma leitura por dia, a partir das 6h) e os bairros no mapa
        // (1 consulta por segundo no serviço público)
        await crawlSiteInventory().catch((e) => log.error("site_inventory.failed", { code: errorCode(e) }));
        await refreshAreaGeocodes().catch((e) => log.error("geo.areas_failed", { code: errorCode(e) }));
        // site da imobiliária: imóveis novos para o radar/clientes em busca e anúncios que saíram antes da visita
        await watchDemandOnSite().catch((e) => log.error("site_watch.demand_failed", { code: errorCode(e) }));
        await checkVisitListings().catch((e) => log.error("site_watch.listings_failed", { code: errorCode(e) }));
        await backfillPreAnalysisLinks().catch((e) => log.error("preanalysis_links.failed", { code: errorCode(e) }));
        await sendMonthlyReportNotice().catch((e) => log.error("monthly_report_notice.failed", { code: errorCode(e) }));
        await maybeDailyBackup().catch((e) => log.error("backup.check_failed", { code: errorCode(e) }));

      }
    } catch (e) {
      log.error("worker.tick_failed", { code: errorCode(e) });
      await recordError({ source: "worker", message: `${errorCode(e)}: ${(e as Error)?.message ?? ""}`, path: "worker" });
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
  await db.$disconnect();
  log.info("worker.stopped");
}

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    stopping = true;
    log.info("worker.stopping", { signal: sig });
    setTimeout(() => process.exit(0), 25_000).unref();
  });
}

if (process.env.VITEST !== "true") {
  main().catch((e) => {
    log.error("worker.crashed", { code: errorCode(e) });
    process.exit(1);
  });
}
