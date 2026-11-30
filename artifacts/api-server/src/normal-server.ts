import app from "./app";
import {startTelegramWorker} from "./services/telegram-worker";
import {startOwnerNotificationWorker} from "./services/owner-notification-worker";
import { pool, setDatabaseDiagnosticReporter } from "@workspace/db";
import { logger } from "./lib/logger";
import { createIndependentBackgroundTasks } from "./lib/background-task";
import { dispatchCommunicationDeliveries } from "./services/communication-service";
import { createDevelopmentCommunicationProviders } from "./services/communication-providers";
import { reconcileFinanceCommunicationIntents } from "./routes/finance-communication-service";
import { evaluateSubscriptionSchools } from "./services/subscription-enforcement";
import { developmentWorkersPaused } from "./lib/development-worker-policy";
import { assessScheduledSchools } from "./services/attendance-scheduler";
import { queueAttendanceCutoffCommunication } from "./routes/attendance";
import { verifyRemovalRuntimeTarget } from "./services/development-settlement-removal";
import { queueTeacherPeriodNotifications } from "./services/teacher-period-notifications";
import {createCalendarRolloverTick} from "./services/academic-calendar-rollover-worker";
import {createGuardedBackgroundTask} from "./lib/background-task";
import {queueWeeklyFinancialReminders} from "./services/financial-reminder-worker";

// Route sanitized pool diagnostics (SQLSTATE/category only) into structured logs.
setDatabaseDiagnosticReporter((event, diagnostic) => {
  logger.warn({ databaseDiagnostic: { event, ...diagnostic } }, "Database connection event");
});

const rawPort = process.env["PORT"];
if (!rawPort) throw new Error("PORT environment variable is required but was not provided.");
const port = Number(rawPort);
if (Number.isNaN(port) || port <= 0) throw new Error(`Invalid PORT value: "${rawPort}"`);

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }
  logger.info({ port }, "Server listening");
  if (process.env.NODE_ENV === "development" && !process.env.REPLIT_DEPLOYMENT) {
    logger.info({databaseTarget:pool.targetDiagnostic,configurationSource:
      process.env.EDUCORE_TERMINAL_TEST_MODE !== undefined ? "EXPLICIT_TERMINAL_TEST_TARGET" : "DATABASE_URL_PG_RESOLUTION",
      communicationWorkerUsesApiPool:true}, "Development database configuration provenance");
  }
  // The Development pause must cover *all* startup workers, including the
  // separately opted-in Telegram poller and Owner notification dispatcher.
  // Ordinary authenticated HTTP routes remain available for controlled review.
  if (developmentWorkersPaused()) {
    logger.warn("All Development background workers paused; no startup polling or notification dispatch");
    return;
  }
  startTelegramWorker();
  startOwnerNotificationWorker(pool);
  // Independent startup catch-up and retry loop. Retains the existing complete
  // Development worker pause above; no new environment or LIVE switch is set.
  const rollover=createGuardedBackgroundTask("Academic calendar rollover",
    createCalendarRolloverTick(pool,logger),logger);
  void rollover();
  setInterval(()=>void rollover(),60_000).unref();
  if (process.env.NODE_ENV === "development" && !process.env.REPLIT_DEPLOYMENT) {
    void verifyRemovalRuntimeTarget().then((verified) => {
      logger.info({ developmentSettlementRemovalIsolation: verified },
        verified ? "Development settlement removal target verified; every action rechecks isolation"
          : "Development settlement removal disabled: runtime target isolation is not confirmed");
    });
  }
  let lastSubscriptionEvaluation = 0;
  let lastFinancialReminderEvaluation = 0;
  const dispatch = createIndependentBackgroundTasks([{
    name: "Communication maintenance worker",
    run: async () => {
      if (Date.now() - lastSubscriptionEvaluation >= 60_000) {
        await evaluateSubscriptionSchools();
        lastSubscriptionEvaluation = Date.now();
      }
    },
  }, {
    name: "School-local attendance assessment worker",
    run: async () => {
        await assessScheduledSchools(queueAttendanceCutoffCommunication);
    },
  }, {
    name: "Finance communication intent maintenance",
    run: async () => {
      await reconcileFinanceCommunicationIntents(pool, 50);
    },
  }, {
    name: "Teacher period notification intent worker",
    run: async () => { await queueTeacherPeriodNotifications(pool); },
  }, {
    name: "Monday and Friday financial reminder intent worker",
    run: async () => {
      if(Date.now()-lastFinancialReminderEvaluation<60_000)return;
      await queueWeeklyFinancialReminders(pool);
      lastFinancialReminderEvaluation=Date.now();
    },
  }, {
    name: "Communication delivery worker",
    run: async () => {
      await dispatchCommunicationDeliveries(pool, 50, {
        allowConfiguredProviders: process.env.NODE_ENV === "production",
        providers: process.env.NODE_ENV === "production" ? undefined :
          createDevelopmentCommunicationProviders(process.env),
      });
    },
  }], logger);
  void dispatch();
  setInterval(() => void dispatch(), 15_000).unref();
});
