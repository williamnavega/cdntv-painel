import { env } from "../env.js";
import { query } from "../db/pool.js";
import { getSettings, type SettingsMap } from "./settings.service.js";
import { normalizePhone, sendEvolutionText } from "./evolution-whatsapp.provider.js";
import { sendExternalWhatsappText } from "./external-whatsapp.provider.js";
import { sendSmtpEmail } from "./email.provider.js";

export type NotificationChannel = "whatsapp" | "email" | "both";
export type NotificationType =
  | "user_registration_code"
  | "password_reset_code"
  | "password_change_code"
  | "phone_confirmation_code"
  | "email_confirmation_code"
  | "two_factor_code"
  | "generic_alert"
  | "admin_alert"
  | "system_error"
  | string;

type BaseNotificationInput = {
  userId?: string | null;
  type?: NotificationType;
  templateKey?: string | null;
  metadata?: Record<string, unknown>;
  sensitive?: boolean;
  maxAttempts?: number;
};

export type WhatsAppNotificationInput = BaseNotificationInput & {
  to: string;
  message: string;
  fallbackEmailTo?: string;
  fallbackEmailSubject?: string;
  fallbackEmailText?: string;
  fallbackEmailHtml?: string;
};

export type EmailNotificationInput = BaseNotificationInput & {
  to: string;
  subject: string;
  text: string;
  html?: string;
  allowDefaultBcc?: boolean;
};

type NotificationRow = {
  id: string;
  channel: NotificationChannel;
  recipient: string;
  subject: string | null;
  message: string;
  template_key: string | null;
  type: string;
  provider: string;
  attempts: number;
  max_attempts: number;
  metadata: Record<string, unknown> | null;
};

export async function sendWhatsApp(to: string, message: string, metadata: Record<string, unknown> = {}) {
  return sendWhatsAppNotification({ to, message, metadata });
}

export async function sendWhatsAppNotification(input: WhatsAppNotificationInput) {
  const settings = await getSettings();
  if (!notificationsEnabled(settings)) throw new Error("Notificacoes desativadas");
  const provider = settings["whatsapp.provider"] ?? env.WHATSAPP_PROVIDER;
  if (provider === "disabled") throw new Error("WhatsApp desativado nas configuracoes");
  const recipient = normalizePhone(input.to);
  const maxAttempts = input.maxAttempts ?? notificationMaxAttempts(settings);
  const log = await createNotificationLog({
    userId: input.userId,
    channel: "whatsapp",
    type: input.type || "generic_alert",
    recipient,
    subject: input.fallbackEmailSubject || null,
    message: input.sensitive ? "[conteudo sensivel omitido]" : input.message,
    templateKey: input.templateKey || null,
    provider,
    maxAttempts,
    metadata: input.metadata || {}
  });
  const result = await deliverWhatsAppLog(log.id, recipient, input.message, provider, settings, 0, maxAttempts);
  if (!result.success && input.fallbackEmailTo && notificationsEmailFallback(settings)) {
    const fallback = await sendEmailNotification({
      to: input.fallbackEmailTo,
      subject: input.fallbackEmailSubject || "Notificação Monitor CDN TV",
      text: input.fallbackEmailText || input.message,
      html: input.fallbackEmailHtml,
      type: input.type,
      templateKey: input.templateKey,
      metadata: { ...(input.metadata || {}), fallbackFrom: "whatsapp", whatsappRecipient: recipient },
      sensitive: input.sensitive,
      allowDefaultBcc: !input.sensitive
    });
    if (fallback.success) return { ...fallback, fallbackFrom: "whatsapp", original: result };
  }
  return result;
}

export async function sendEmail(to: string, subject: string, text: string, html?: string, metadata: Record<string, unknown> = {}) {
  return sendEmailNotification({ to, subject, text, html, metadata });
}

export async function sendEmailNotification(input: EmailNotificationInput) {
  const settings = await getSettings();
  if (!notificationsEnabled(settings)) throw new Error("Notificacoes desativadas");
  const maxAttempts = input.maxAttempts ?? notificationMaxAttempts(settings);
  const log = await createNotificationLog({
    userId: input.userId,
    channel: "email",
    type: input.type || "generic_alert",
    recipient: input.to,
    subject: input.subject,
    message: input.sensitive ? "[conteudo sensivel omitido]" : input.text,
    templateKey: input.templateKey || null,
    provider: "smtp",
    maxAttempts,
    metadata: input.metadata || {}
  });
  return deliverEmailLog(log.id, input, settings, 0, maxAttempts);
}

export async function sendMultiChannel(input: {
  user?: { id?: string | null; email?: string | null; phone?: string | null; name?: string | null };
  subject: string;
  message: string;
  html?: string;
  channels: NotificationChannel[];
  type?: NotificationType;
  templateKey?: string | null;
  metadata?: Record<string, unknown>;
  sensitive?: boolean;
}) {
  const results = [];
  if (input.channels.includes("whatsapp") || input.channels.includes("both")) {
    if (input.user?.phone) {
      results.push(await sendWhatsAppNotification({
        to: input.user.phone,
        message: input.message,
        fallbackEmailTo: input.user.email || undefined,
        fallbackEmailSubject: input.subject,
        fallbackEmailText: input.message,
        fallbackEmailHtml: input.html,
        userId: input.user.id || null,
        type: input.type,
        templateKey: input.templateKey,
        metadata: input.metadata,
        sensitive: input.sensitive
      }));
    }
  }
  if (input.channels.includes("email") || input.channels.includes("both")) {
    if (input.user?.email) {
      results.push(await sendEmailNotification({
        to: input.user.email,
        subject: input.subject,
        text: input.message,
        html: input.html,
        userId: input.user.id || null,
        type: input.type,
        templateKey: input.templateKey,
        metadata: input.metadata,
        sensitive: input.sensitive,
        allowDefaultBcc: !input.sensitive
      }));
    }
  }
  return results;
}

export async function sendByPreferredChannel(user: { id?: string | null; email?: string | null; phone?: string | null }, subject: string, message: string, metadata: Record<string, unknown> = {}) {
  const settings = await getSettings();
  const preferred = settings["notifications.defaultChannel"] || env.DEFAULT_NOTIFICATION_CHANNEL;
  if (preferred === "email") {
    if (user.email) return sendEmailNotification({ to: user.email, subject, text: message, userId: user.id || null, metadata });
    if (user.phone) return sendWhatsAppNotification({ to: user.phone, message, userId: user.id || null, metadata });
  }
  if (user.phone) return sendWhatsAppNotification({ to: user.phone, message, fallbackEmailTo: user.email || undefined, fallbackEmailSubject: subject, userId: user.id || null, metadata });
  if (user.email) return sendEmailNotification({ to: user.email, subject, text: message, userId: user.id || null, metadata });
  throw new Error("usuario sem telefone ou e-mail para notificacao");
}

export async function retryFailedNotifications(limit = 25) {
  const settings = await getSettings();
  if (!notificationsEnabled(settings)) return { retried: 0, sent: 0, failed: 0 };
  const rows = await query<NotificationRow>(
    `SELECT id, channel, recipient, subject, message, template_key, type, provider, attempts, max_attempts, metadata
     FROM notification_logs
     WHERE status IN ('failed', 'retrying')
       AND attempts < max_attempts
       AND (next_retry_at IS NULL OR next_retry_at <= now())
     ORDER BY created_at
     LIMIT $1`,
    [limit]
  );
  let sent = 0;
  let failed = 0;
  for (const row of rows.rows) {
    if (row.message === "[conteudo sensivel omitido]") {
      await markAsFailed(row.id, "notificacao sensivel nao pode ser reenviada automaticamente", row.max_attempts - 1, row.max_attempts, settings);
      failed += 1;
      continue;
    }
    const result = row.channel === "email"
      ? await deliverEmailLog(row.id, { to: row.recipient, subject: row.subject || "Notificação Monitor CDN TV", text: row.message }, settings, row.attempts, row.max_attempts)
      : await deliverWhatsAppLog(row.id, row.recipient, row.message, row.provider, settings, row.attempts, row.max_attempts);
    if (result.success) sent += 1;
    else failed += 1;
  }
  return { retried: rows.rowCount, sent, failed };
}

export async function markAsSent(notificationId: string, providerResponse: unknown, providerMessageId?: string) {
  await query(
    `UPDATE notification_logs
     SET status='sent', provider_response=$2, provider_message_id=$3, sent_at=now(), error_message=NULL, next_retry_at=NULL, updated_at=now()
     WHERE id=$1`,
    [notificationId, JSON.stringify(providerResponse || {}), providerMessageId || null]
  );
}

export async function markAsFailed(notificationId: string, error: string, previousAttempts: number, maxAttempts: number, settings?: SettingsMap) {
  const attempts = previousAttempts + 1;
  const retrying = attempts < maxAttempts;
  const retryInterval = notificationRetryMinutes(settings || await getSettings());
  await query(
    `UPDATE notification_logs
     SET status=$2, attempts=$3, error_message=$4, failed_at=now(),
       next_retry_at=CASE WHEN $2='retrying' THEN now()+($5::text || ' minutes')::interval ELSE NULL END,
       updated_at=now()
     WHERE id=$1`,
    [notificationId, retrying ? "retrying" : "failed", attempts, sanitizeProviderError(error), retryInterval]
  );
}

async function deliverWhatsAppLog(id: string, recipient: string, message: string, provider: string, settings: SettingsMap, previousAttempts: number, maxAttempts: number) {
  await query("UPDATE notification_logs SET attempts=$2, updated_at=now() WHERE id=$1", [id, previousAttempts + 1]);
  try {
    const response = provider === "evolution"
      ? await sendEvolutionText(recipient, message, settings)
      : await sendExternalWhatsappText(recipient, message);
    await markAsSent(id, response.response, response.providerMessageId);
    return { success: true, channel: "whatsapp", provider: response.provider, recipient, status: "sent", response: response.response };
  } catch (error) {
    const messageError = error instanceof Error ? error.message : "erro desconhecido";
    await markAsFailed(id, messageError, previousAttempts, maxAttempts, settings);
    return { success: false, channel: "whatsapp", provider, recipient, status: "failed", error: sanitizeProviderError(messageError) };
  }
}

async function deliverEmailLog(id: string, input: EmailNotificationInput, settings: SettingsMap, previousAttempts: number, maxAttempts: number) {
  await query("UPDATE notification_logs SET attempts=$2, updated_at=now() WHERE id=$1", [id, previousAttempts + 1]);
  try {
    const response = await sendSmtpEmail(input, settings);
    await markAsSent(id, { messageId: response.messageId, accepted: response.accepted, rejected: response.rejected }, response.messageId);
    return { success: true, channel: "email", provider: "smtp", recipient: input.to, status: "sent", response: { messageId: response.messageId } };
  } catch (error) {
    const messageError = error instanceof Error ? error.message : "erro desconhecido";
    await markAsFailed(id, messageError, previousAttempts, maxAttempts, settings);
    return { success: false, channel: "email", provider: "smtp", recipient: input.to, status: "failed", error: sanitizeProviderError(messageError) };
  }
}

async function createNotificationLog(input: {
  userId?: string | null;
  channel: NotificationChannel;
  type: string;
  recipient: string;
  subject: string | null;
  message: string;
  templateKey: string | null;
  provider: string;
  maxAttempts: number;
  metadata: Record<string, unknown>;
}) {
  const result = await query<{ id: string }>(
    `INSERT INTO notification_logs(user_id, channel, type, recipient, subject, message, template_key, provider, max_attempts, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING id`,
    [
      input.userId || null,
      input.channel,
      input.type,
      input.recipient,
      input.subject,
      input.message,
      input.templateKey,
      input.provider,
      input.maxAttempts,
      JSON.stringify(input.metadata || {})
    ]
  );
  return result.rows[0];
}

function notificationsEnabled(settings: SettingsMap) {
  return (settings["notifications.enabled"] ?? String(env.APP_NOTIFICATION_ENABLED)) === "true";
}

function notificationsEmailFallback(settings: SettingsMap) {
  return (settings["notifications.emailFallback"] ?? String(env.ENABLE_EMAIL_FALLBACK)) === "true";
}

function notificationMaxAttempts(settings: SettingsMap) {
  return Number(settings["notifications.maxAttempts"] || env.NOTIFICATION_MAX_ATTEMPTS || 3);
}

function notificationRetryMinutes(settings: SettingsMap) {
  return Number(settings["notifications.retryIntervalMinutes"] || env.NOTIFICATION_RETRY_INTERVAL_MINUTES || 5);
}

function sanitizeProviderError(value: string) {
  return value
    .replace(/apikey\s*[:=]\s*[^,\s]+/gi, "apikey=[redacted]")
    .replace(/token\s*[:=]\s*[^,\s]+/gi, "token=[redacted]")
    .replace(/password\s*[:=]\s*[^,\s]+/gi, "password=[redacted]");
}
