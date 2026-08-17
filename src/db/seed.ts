import bcrypt from "bcryptjs";
import { env } from "../env.js";
import { setSetting } from "../services/settings.service.js";
import { pool, query } from "./pool.js";

async function main() {
  const exists = await query("SELECT id FROM users WHERE email = $1", [env.PANEL_ADMIN_EMAIL]);
  if (!exists.rowCount) {
    if (!env.PANEL_ADMIN_PASSWORD) throw new Error("PANEL_ADMIN_PASSWORD e obrigatorio para seed inicial");
    const passwordHash = await bcrypt.hash(env.PANEL_ADMIN_PASSWORD, 12);
    await query(
      "INSERT INTO users(email, name, password_hash, role) VALUES ($1, $2, $3, 'admin')",
      [env.PANEL_ADMIN_EMAIL, "Administrador", passwordHash]
    );
    console.log(`Admin criado: ${env.PANEL_ADMIN_EMAIL}`);
  }

  await setDefaultSetting("cdn.baseUrl", env.CDN_BASE_URL, false);
  await setDefaultSetting("cdn.channelPath", env.CDN_CHANNEL_PATH, false);
  if (env.CDN_USERNAME) await setDefaultSetting("cdn.username", env.CDN_USERNAME, false);
  if (env.CDN_PASSWORD) await setDefaultSetting("cdn.password", env.CDN_PASSWORD, true);
  await setDefaultSetting("cdn.originHost", env.CDN_ORIGIN_HOST, false);
  await setDefaultSetting("collector.intervalSeconds", String(env.COLLECT_INTERVAL_SECONDS), false);
  await setDefaultSetting("alerts.enabled", String(env.ALERTS_ENABLED), false);
  await setDefaultSetting("alerts.cooldownMinutes", "30", false);
  await setDefaultSetting("alerts.minProblemSeconds", "120", false);
  await setDefaultSetting("alerts.minRecoverySeconds", "120", false);
  await setDefaultSetting("alerts.maxPerChannelHour", "4", false);
  await setDefaultSetting("alerts.maxPerChannelDay", "3", false);
  await setDefaultSetting("alerts.recurringFallsPerHour", "3", false);
  await setDefaultSetting("alerts.recurringFallsPerDay", "5", false);
  await setDefaultSetting("alerts.recurringCooldownHours", "6", false);
  await setDefaultSetting("alerts.summaryEnabled", "true", false);
  await setDefaultSetting("alerts.summaryIntervalHours", "6", false);
  await setDefaultSetting("alerts.summaryTime1", "12:00", false);
  await setDefaultSetting("alerts.summaryTime2", "00:00", false);
  await setDefaultSetting("alerts.summarySendIfEmpty", "false", false);
  await setDefaultSetting("alerts.summaryLimitMode", "top10", false);
  await setDefaultSetting("alerts.summaryMaxChannels", "10", false);
  await setDefaultSetting("alerts.nightlyEnabled", "true", false);
  await setDefaultSetting("alerts.nightlyTime", "23:55", false);
  await setDefaultSetting("alerts.nightlyTopChannels", "10", false);
  await setDefaultSetting("alerts.nightlyTopVod", "10", false);
  await setDefaultSetting("alerts.sendRecovery", "true", false);
  await setDefaultSetting("alerts.groupThreshold", "5", false);
  await setDefaultSetting("whatsapp.provider", env.WHATSAPP_PROVIDER, false);
  await setDefaultSetting("whatsapp.destination", env.WHATSAPP_DESTINATION, false);
  await setDefaultSetting("whatsapp.connectionName", env.WHATSAPP_CONNECTION_NAME, false);
  await setDefaultSetting("whatsapp.connectionId", env.WHATSAPP_CONNECTION_ID, false);
  await setDefaultSetting("whatsapp.evolutionServer", env.EVOLUTION_API_URL || "", false);
  await setDefaultSetting("whatsapp.instanceName", env.EVOLUTION_INSTANCE || env.WHATSAPP_CONNECTION_NAME, false);
  await setDefaultSetting("whatsapp.instanceToken", env.EVOLUTION_API_KEY || env.WHATSAPP_CONNECTION_ID || "", true);
  await setDefaultSetting("email.enabled", String(env.MAIL_ENABLED), false);
  await setDefaultSetting("email.smtpHost", env.MAIL_HOST || env.EMAIL_SMTP_HOST || "", false);
  await setDefaultSetting("email.smtpPort", String(env.MAIL_PORT || env.EMAIL_SMTP_PORT || 587), false);
  await setDefaultSetting("email.smtpSecure", String(env.MAIL_SECURE ?? env.EMAIL_SMTP_SECURE ?? false), false);
  await setDefaultSetting("email.smtpUser", env.MAIL_USERNAME || env.EMAIL_SMTP_USER || "", false);
  if (env.MAIL_PASSWORD || env.EMAIL_SMTP_PASS) await setDefaultSetting("email.smtpPass", env.MAIL_PASSWORD || env.EMAIL_SMTP_PASS || "", true);
  await setDefaultSetting("email.from", env.MAIL_FROM_ADDRESS || env.EMAIL_FROM || "", false);
  await setDefaultSetting("email.adminNotify", env.PANEL_ADMIN_EMAIL, false);
  await setDefaultSetting("email.bccDefault", env.MAIL_BCC_DEFAULT || "", false);
  await setDefaultSetting("email.resetTokenMinutes", "30", false);
  await setDefaultSetting("notifications.enabled", String(env.APP_NOTIFICATION_ENABLED), false);
  await setDefaultSetting("notifications.defaultChannel", env.DEFAULT_NOTIFICATION_CHANNEL, false);
  await setDefaultSetting("notifications.emailFallback", String(env.ENABLE_EMAIL_FALLBACK), false);
  await setDefaultSetting("notifications.maxAttempts", String(env.NOTIFICATION_MAX_ATTEMPTS), false);
  await setDefaultSetting("notifications.retryIntervalMinutes", String(env.NOTIFICATION_RETRY_INTERVAL_MINUTES), false);
  await setDefaultSetting("validationCode.length", String(env.VALIDATION_CODE_LENGTH), false);
  await setDefaultSetting("validationCode.expirationMinutes", String(env.VALIDATION_CODE_EXPIRATION_MINUTES), false);
  await setDefaultSetting("validationCode.maxAttempts", String(env.VALIDATION_CODE_MAX_ATTEMPTS), false);
  await setDefaultSetting("validationCode.blockMinutes", String(env.VALIDATION_CODE_BLOCK_MINUTES), false);
  await setDefaultSetting("noc.watchdogMaxDelayMinutes", "5", false);
  await setDefaultSetting("noc.massOutageThreshold", "10", false);
  await setDefaultSetting("noc.bitrateDropPercent", "60", false);
  await setDefaultSetting("noc.bitrateDropMinSeconds", "120", false);
  await setDefaultSetting("noc.bitrateMinBaselineKbps", "300", false);

  const recipients = await query("SELECT id FROM alert_recipients LIMIT 1");
  if (!recipients.rowCount) {
    await query("INSERT INTO alert_recipients(name, phone, active) VALUES ($1,$2,true) ON CONFLICT DO NOTHING", ["Unir Telecom", env.WHATSAPP_DESTINATION]);
  }

  const providers = await query("SELECT id FROM cdntv_providers LIMIT 1").catch(() => ({ rowCount: 1 }));
  if (!providers.rowCount) {
    const initialProviders = [
      ["Infotech SGP", "https://infotech1.sgp.tsmx.com.br/ws/cdntv/auth", "SGP", 10],
      ["Shalon VigoWeb", "https://shalon.vigoweb.com.br/api/cdntv_auth", "Generico", 20],
      ["Navega Hubsoft", "https://api.navegainternet.hubsoft.com.br/api/plataforma/technobox/auth/gbzeFk24v2HZ1b8DuqQTTIyP9SaXlrkm01IsZeqyrh5Xfp8XAM3liR3vt6HvpLP7", "Hubsoft", 30],
      ["Technet Hubsoft", "https://api.technet.hubsoft.com.br/api/plataforma/technobox/auth/70Uw860biYrVDbWH9GE1QJa60cPUB9", "Hubsoft", 40],
      ["StartXNet SGP", "https://startxnet.sgp.net.br/api/cdntv/auth", "SGP", 50]
    ];
    for (const provider of initialProviders) {
      await query(
        "INSERT INTO cdntv_providers(name, api_url, integration_type, priority, active, method, timeout_ms) VALUES ($1,$2,$3,$4,true,'GET',8000)",
        provider
      );
    }
  }
}

async function setDefaultSetting(key: string, value: string, encrypted = false) {
  const existing = await query("SELECT key FROM app_settings WHERE key=$1", [key]);
  if (!existing.rowCount) await setSetting(key, value, encrypted);
}

main().finally(() => pool.end());
