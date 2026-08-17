import { env } from "./env.js";
import { query } from "./db/pool.js";
import { getSettings, type SettingsMap } from "./services/settings.service.js";
import { runCollection } from "./services/collector.service.js";
import { evaluateScheduledChannelRestart } from "./services/cdn-channel-restart.service.js";
import { retryFailedNotifications } from "./services/notification.service.js";
import { removeExpiredCodes } from "./services/validation-code.service.js";
import { logger } from "./utils/logger.js";

let running = false;

async function intervalMs() {
  const settings = await getSettings(["collector.intervalSeconds"]).catch(() => ({} as SettingsMap));
  return Number(settings["collector.intervalSeconds"] || env.COLLECT_INTERVAL_SECONDS) * 1000;
}

async function tick() {
  if (running) return;
  running = true;
  try {
    await runCollection();
    await evaluateScheduledChannelRestart().catch((error) => {
      logger.error({ err: error instanceof Error ? error.message : String(error) }, "automacao de reinicio CDN falhou");
    });
    await retryFailedNotifications().catch((error) => {
      logger.error({ err: error instanceof Error ? error.message : String(error) }, "retry de notificacoes falhou");
    });
    await removeExpiredCodes().catch((error) => {
      logger.error({ err: error instanceof Error ? error.message : String(error) }, "limpeza de codigos expirados falhou");
    });
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "worker tick falhou");
  } finally {
    running = false;
    setTimeout(tick, await intervalMs());
  }
}

await query("SELECT 1");
logger.info("worker CDN iniciado");
void tick();
