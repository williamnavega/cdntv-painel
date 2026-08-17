import bcrypt from "bcryptjs";
import { randomInt } from "node:crypto";
import { query } from "../db/pool.js";
import { env } from "../env.js";
import { normalizePhone } from "./evolution-whatsapp.provider.js";
import { getSettings, type SettingsMap } from "./settings.service.js";
import { renderEmail, renderWhatsApp } from "./notification-template.service.js";
import { sendEmailNotification, sendWhatsAppNotification, type NotificationChannel } from "./notification.service.js";

export type ValidationPurpose =
  | "user_registration"
  | "password_reset"
  | "password_change"
  | "phone_confirmation"
  | "email_confirmation"
  | "two_factor_auth"
  | "sensitive_action"
  | "account_recovery"
  | "generic_validation";

export type ValidationUser = {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
};

export async function sendValidationCode(input: {
  user: ValidationUser;
  purpose: ValidationPurpose;
  channels?: NotificationChannel[];
  ip?: string | null;
  userAgent?: string | null;
}) {
  const settings = await getSettings();
  const length = clamp(Number(settings["validationCode.length"] || env.VALIDATION_CODE_LENGTH || 6), 4, 8);
  const expiresMinutes = Number(settings["validationCode.expirationMinutes"] || env.VALIDATION_CODE_EXPIRATION_MINUTES || 10);
  const maxAttempts = Number(settings["validationCode.maxAttempts"] || env.VALIDATION_CODE_MAX_ATTEMPTS || 5);
  const channels = normalizeChannels(input.channels, settings);
  const code = generateNumericCode(length);
  const codeHash = await bcrypt.hash(code, 12);
  const recipient = recipientsForChannels(input.user, channels);
  await enforceRateLimit(input.user.id, input.purpose, recipient);

  const inserted = await query<{ id: string }>(
    `INSERT INTO validation_codes(user_id, purpose, code_hash, channel, recipient, expires_at, max_attempts, metadata)
     VALUES ($1,$2,$3,$4,$5,now()+($6::text || ' minutes')::interval,$7,$8)
     RETURNING id`,
    [
      input.user.id,
      input.purpose,
      codeHash,
      channels.includes("both") ? "both" : channels[0],
      recipient,
      expiresMinutes,
      maxAttempts,
      JSON.stringify({ ip: input.ip || null, userAgent: input.userAgent || null })
    ]
  );

  const templateKey = templateForPurpose(input.purpose);
  const variables = {
    nome_usuario: input.user.name,
    nome_projeto: "Monitor CDN TV",
    codigo_validacao: code,
    tempo_expiracao: expiresMinutes
  };
  const results = [];
  if ((channels.includes("whatsapp") || channels.includes("both")) && input.user.phone) {
    results.push(await sendWhatsAppNotification({
      to: input.user.phone,
      message: renderWhatsApp(templateKey, variables),
      userId: input.user.id,
      type: templateKey,
      templateKey,
      metadata: { validationCodeId: inserted.rows[0].id, purpose: input.purpose },
      sensitive: true,
      fallbackEmailTo: input.user.email || undefined,
      fallbackEmailSubject: renderEmail(templateKey, variables).subject,
      fallbackEmailText: renderEmail(templateKey, variables).text,
      fallbackEmailHtml: renderEmail(templateKey, variables).html
    }));
  }
  if ((channels.includes("email") || channels.includes("both")) && input.user.email) {
    const email = renderEmail(templateKey, variables);
    results.push(await sendEmailNotification({
      to: input.user.email,
      subject: email.subject,
      text: email.text,
      html: email.html,
      userId: input.user.id,
      type: templateKey,
      templateKey,
      metadata: { validationCodeId: inserted.rows[0].id, purpose: input.purpose },
      sensitive: true,
      allowDefaultBcc: false
    }));
  }
  if (!results.length || results.every((result) => !result.success)) {
    throw new Error("Falha ao enviar codigo de validacao");
  }

  return { id: inserted.rows[0].id, expiresMinutes, channels, results };
}

export async function validateCode(input: { userId: string; purpose: ValidationPurpose; code: string }) {
  const result = await query<{
    id: string;
    code_hash: string;
    attempts: number;
    max_attempts: number;
    expires_at: string;
    blocked_until: string | null;
  }>(
    `SELECT id, code_hash, attempts, max_attempts, expires_at, blocked_until
     FROM validation_codes
     WHERE user_id=$1 AND purpose=$2 AND status='pending' AND used_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [input.userId, input.purpose]
  );
  const validation = result.rows[0];
  if (!validation) return { valid: false, reason: "codigo invalido ou expirado" };
  if (validation.blocked_until && new Date(validation.blocked_until).getTime() > Date.now()) {
    return { valid: false, reason: "temporariamente bloqueado" };
  }
  if (new Date(validation.expires_at).getTime() < Date.now()) {
    await query("UPDATE validation_codes SET status='expired', updated_at=now() WHERE id=$1", [validation.id]);
    return { valid: false, reason: "codigo expirado" };
  }
  if (validation.attempts >= validation.max_attempts) {
    await blockCode(validation.id);
    return { valid: false, reason: "limite de tentativas atingido" };
  }
  const valid = await bcrypt.compare(input.code, validation.code_hash);
  if (!valid) {
    const attempts = validation.attempts + 1;
    if (attempts >= validation.max_attempts) await blockCode(validation.id);
    else await query("UPDATE validation_codes SET attempts=attempts+1, updated_at=now() WHERE id=$1", [validation.id]);
    return { valid: false, reason: "codigo invalido" };
  }
  await query("UPDATE validation_codes SET status='used', used_at=now(), updated_at=now() WHERE id=$1", [validation.id]);
  await query("UPDATE validation_codes SET status='expired', updated_at=now() WHERE user_id=$1 AND purpose=$2 AND status='pending' AND id<>$3", [input.userId, input.purpose, validation.id]);
  return { valid: true, id: validation.id };
}

export async function removeExpiredCodes() {
  const result = await query("UPDATE validation_codes SET status='expired', updated_at=now() WHERE status='pending' AND expires_at < now()");
  return { expired: result.rowCount || 0 };
}

async function enforceRateLimit(userId: string, purpose: ValidationPurpose, recipient: string) {
  const recent = await query<{ total: number; last_seconds: number | null }>(
    `SELECT count(*)::int total,
      EXTRACT(EPOCH FROM (now() - max(created_at)))::int last_seconds
     FROM validation_codes
     WHERE user_id=$1 AND purpose=$2 AND recipient=$3 AND created_at > now() - interval '10 minutes'`,
    [userId, purpose, recipient]
  );
  const row = recent.rows[0];
  if ((row.last_seconds ?? 9999) < 60 || row.total >= 5) throw new Error("Aguarde antes de solicitar outro codigo");
}

async function blockCode(id: string) {
  const settings = await getSettings();
  const blockMinutes = Number(settings["validationCode.blockMinutes"] || env.VALIDATION_CODE_BLOCK_MINUTES || 15);
  await query(
    "UPDATE validation_codes SET status='blocked', attempts=attempts+1, blocked_until=now()+($2::text || ' minutes')::interval, updated_at=now() WHERE id=$1",
    [id, blockMinutes]
  );
}

function normalizeChannels(channels: NotificationChannel[] | undefined, settings: SettingsMap): NotificationChannel[] {
  if (channels?.length) return channels;
  const defaultChannel = settings["notifications.defaultChannel"] || env.DEFAULT_NOTIFICATION_CHANNEL || "whatsapp";
  return [defaultChannel as NotificationChannel];
}

function recipientsForChannels(user: ValidationUser, channels: NotificationChannel[]) {
  const values = [];
  if ((channels.includes("whatsapp") || channels.includes("both")) && user.phone) values.push(normalizePhone(user.phone));
  if ((channels.includes("email") || channels.includes("both")) && user.email) values.push(user.email);
  if (!values.length) throw new Error("usuario sem telefone ou e-mail para envio do codigo");
  return values.join(",");
}

function generateNumericCode(length: number) {
  const min = 10 ** (length - 1);
  const max = 10 ** length - 1;
  return String(randomInt(min, max));
}

function templateForPurpose(purpose: ValidationPurpose) {
  if (purpose === "user_registration") return "user_registration_code";
  if (purpose === "password_reset" || purpose === "password_change" || purpose === "account_recovery") return "password_reset_code";
  if (purpose === "phone_confirmation") return "phone_confirmation_code";
  if (purpose === "email_confirmation") return "email_confirmation_code";
  if (purpose === "two_factor_auth") return "two_factor_code";
  return "two_factor_code";
}

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}
