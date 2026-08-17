import { query } from "../db/pool.js";
import { logger } from "../utils/logger.js";
import { createCdnSession, fetchCdnPathWithSession } from "./cdn-client.service.js";
import { getSettings, type SettingsMap } from "./settings.service.js";

export type ChannelRestartSettings = {
  enabled: boolean;
  startDisabled?: boolean;
  time: string;
  timezone: string;
  windowMinutes: number;
};

export type ScheduledRestartDecision = {
  shouldRun: boolean;
  scheduledDate: string;
  localTime: string;
  reason?: string;
};

type RestartTrigger = "scheduled" | "manual";

const DEFAULT_SETTINGS: ChannelRestartSettings = {
  enabled: true,
  startDisabled: false,
  time: "04:00",
  timezone: "America/Bahia",
  windowMinutes: 90
};

export async function channelRestartSettings() {
  const settings = await getSettings([
    "cdn.autoRestart.enabled",
    "cdn.channelStart.disabled",
    "cdn.autoRestart.time",
    "cdn.autoRestart.timezone",
    "cdn.autoRestart.windowMinutes"
  ]).catch(() => ({} as SettingsMap));
  return normalizeRestartSettings(settings);
}

export async function channelRestartStatus() {
  const settings = await channelRestartSettings();
  const runs = await query(
    `SELECT id, trigger_type, scheduled_date, status, started_at, finished_at, channel_count, response_status, error_message, metadata
     FROM cdn_channel_restart_runs
     ORDER BY started_at DESC
     LIMIT 10`
  );
  return { settings, runs: runs.rows };
}

export async function evaluateScheduledChannelRestart(now = new Date()) {
  const settings = await channelRestartSettings();
  const decision = scheduledRestartDecision(now, settings);
  if (!decision.shouldRun) return { ran: false, reason: decision.reason || "fora da janela", decision };

  const inserted = await query<{ id: number }>(
    `INSERT INTO cdn_channel_restart_runs(trigger_type, scheduled_date, status, metadata)
     VALUES ('scheduled', $1::date, 'running', $2::jsonb)
     ON CONFLICT (scheduled_date) WHERE trigger_type = 'scheduled' DO NOTHING
     RETURNING id`,
    [decision.scheduledDate, JSON.stringify({ scheduledTime: settings.time, localTime: decision.localTime, timezone: settings.timezone })]
  );
  const runId = inserted.rows[0]?.id;
  if (!runId) return { ran: false, reason: "já executado hoje", decision };

  const result = await executeRestartRun(runId, "scheduled", null, null);
  return { ran: true, decision, ...result };
}

export async function runChannelRestartNow(input: { userId?: string | null; ip?: string | null } = {}) {
  const settings = await channelRestartSettings();
  if (settings.startDisabled) {
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      input.userId || null,
      "cdn.channels.restart_all_blocked",
      JSON.stringify({ reason: "channel_start_disabled" }),
      input.ip || null
    ]);
    throw new Error("Start/reinicio de canais esta desabilitado nas configuracoes");
  }

  const inserted = await query<{ id: number }>(
    `INSERT INTO cdn_channel_restart_runs(trigger_type, status, created_by, metadata)
     VALUES ('manual', 'running', $1, $2::jsonb)
     RETURNING id`,
    [input.userId || null, JSON.stringify({ requestedBy: input.userId || "system" })]
  );
  return executeRestartRun(inserted.rows[0].id, "manual", input.userId || null, input.ip || null);
}

export function scheduledRestartDecision(now: Date, settings: ChannelRestartSettings): ScheduledRestartDecision {
  const normalized = {
    ...DEFAULT_SETTINGS,
    ...settings,
    time: validTime(settings.time) ? settings.time : DEFAULT_SETTINGS.time,
    windowMinutes: clamp(Number(settings.windowMinutes || DEFAULT_SETTINGS.windowMinutes), 5, 240)
  };
  const local = localDateTimeParts(now, normalized.timezone || DEFAULT_SETTINGS.timezone);
  const scheduledMinutes = minutesFromTime(normalized.time);
  const currentMinutes = local.hour * 60 + local.minute;
  const diff = currentMinutes - scheduledMinutes;
  const localTime = `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}`;

  if (!normalized.enabled) {
    return { shouldRun: false, scheduledDate: local.date, localTime, reason: "automação desativada" };
  }
  if (normalized.startDisabled) {
    return { shouldRun: false, scheduledDate: local.date, localTime, reason: "start de canais desabilitado" };
  }
  if (diff < 0) {
    return { shouldRun: false, scheduledDate: local.date, localTime, reason: "horário ainda não chegou" };
  }
  if (diff > normalized.windowMinutes) {
    return { shouldRun: false, scheduledDate: local.date, localTime, reason: "fora da janela configurada" };
  }
  return { shouldRun: true, scheduledDate: local.date, localTime };
}

async function executeRestartRun(runId: number, triggerType: RestartTrigger, userId: string | null, ip: string | null) {
  try {
    const channelCount = await query<{ total: number }>(
      "SELECT count(*)::int total FROM channels WHERE normalized_status <> 'disabled'"
    );
    const session = await createCdnSession();
    const response = await fetchCdnPathWithSession(session, "/origin/channel/restart-all", {
      method: "POST",
      headers: {
        "X-Requested-With": "XMLHttpRequest",
        Accept: "application/json,text/plain,*/*"
      },
      okStatuses: [200, 204, 302, 303]
    });

    await query(
      `UPDATE cdn_channel_restart_runs
       SET status='success', finished_at=now(), channel_count=$2, response_status=$3, metadata=metadata || $4::jsonb
       WHERE id=$1`,
      [runId, channelCount.rows[0]?.total || 0, response.status, JSON.stringify({ endpoint: "/origin/channel/restart-all" })]
    );
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      userId,
      "cdn.channels.restart_all",
      JSON.stringify({ runId, triggerType, channelCount: channelCount.rows[0]?.total || 0, responseStatus: response.status }),
      ip
    ]);
    logger.info({ runId, triggerType, responseStatus: response.status }, "reinicio em lote CDN executado");
    return { ok: true, runId, channelCount: channelCount.rows[0]?.total || 0, responseStatus: response.status };
  } catch (error) {
    const message = error instanceof Error ? error.message : "erro desconhecido";
    await query(
      `UPDATE cdn_channel_restart_runs
       SET status='failed', finished_at=now(), error_message=$2
       WHERE id=$1`,
      [runId, message]
    );
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      userId,
      "cdn.channels.restart_all_failed",
      JSON.stringify({ runId, triggerType, error: message }),
      ip
    ]);
    logger.error({ runId, triggerType, err: message }, "reinicio em lote CDN falhou");
    throw error;
  }
}

function normalizeRestartSettings(settings: SettingsMap): ChannelRestartSettings {
  return {
    enabled: (settings["cdn.autoRestart.enabled"] ?? String(DEFAULT_SETTINGS.enabled)) === "true",
    startDisabled: (settings["cdn.channelStart.disabled"] ?? "true") === "true",
    time: validTime(settings["cdn.autoRestart.time"]) ? settings["cdn.autoRestart.time"] : DEFAULT_SETTINGS.time,
    timezone: settings["cdn.autoRestart.timezone"] || DEFAULT_SETTINGS.timezone,
    windowMinutes: clamp(Number(settings["cdn.autoRestart.windowMinutes"] || DEFAULT_SETTINGS.windowMinutes), 5, 240)
  };
}

function validTime(value?: string) {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(value || ""));
}

function minutesFromTime(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.floor(value), min), max);
}

function localDateTimeParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    hour: Number(map.hour || 0),
    minute: Number(map.minute || 0)
  };
}
