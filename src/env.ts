import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  APP_PORT: z.coerce.number().int().positive().default(8097),
  APP_BASE_URL: z.string().url().optional(),
  JWT_SECRET: z.string().min(24),
  ENCRYPTION_KEY: z.string().min(24),
  DATABASE_URL: z.string().min(1),
  PANEL_ADMIN_EMAIL: z.string().email().default("admin@unir.local"),
  PANEL_ADMIN_PASSWORD: z.string().min(8).optional(),
  CDN_BASE_URL: z.string().url().default("http://45.184.114.99:8089"),
  CDN_CHANNEL_PATH: z.string().default("/origin/channel/index"),
  CDN_USERNAME: z.string().optional(),
  CDN_PASSWORD: z.string().optional(),
  CDN_ORIGIN_HOST: z.string().default("127.0.0.1"),
  COLLECT_INTERVAL_SECONDS: z.coerce.number().int().min(30).default(60),
  COLLECT_TIMEOUT_MS: z.coerce.number().int().min(5000).default(20000),
  ALERTS_ENABLED: z.coerce.boolean().default(true),
  ALERT_COOLDOWN_MINUTES: z.coerce.number().int().min(1).default(15),
  WHATSAPP_PROVIDER: z.enum(["external_send", "evolution", "disabled"]).default("external_send"),
  WHATSAPP_DESTINATION: z.string().default("557488072477@s.whatsapp.net"),
  WHATSAPP_CONNECTION_NAME: z.string().default("UNIR_ENVIOS"),
  WHATSAPP_CONNECTION_ID: z.string().default(""),
  EXTERNAL_SEND_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  EXTERNAL_SEND_TOKEN: z.preprocess(emptyToUndefined, z.string().optional()),
  APP_NOTIFICATION_ENABLED: z.coerce.boolean().default(true),
  EVOLUTION_ENABLED: z.coerce.boolean().default(true),
  EVOLUTION_API_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  EVOLUTION_INSTANCE: z.preprocess(emptyToUndefined, z.string().optional()),
  EVOLUTION_API_KEY: z.string().optional(),
  MAIL_ENABLED: z.coerce.boolean().default(false),
  MAIL_DRIVER: z.string().default("smtp"),
  MAIL_HOST: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_PORT: z.coerce.number().int().positive().default(465),
  MAIL_SECURE: z.coerce.boolean().default(true),
  MAIL_USERNAME: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_PASSWORD: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_FROM_ADDRESS: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_FROM_NAME: z.string().default("Monitor CDN TV"),
  MAIL_BCC_DEFAULT: z.string().default(""),
  EMAIL_SMTP_HOST: z.preprocess(emptyToUndefined, z.string().optional()),
  EMAIL_SMTP_PORT: z.coerce.number().int().positive().default(587),
  EMAIL_SMTP_SECURE: z.coerce.boolean().default(false),
  EMAIL_SMTP_USER: z.preprocess(emptyToUndefined, z.string().optional()),
  EMAIL_SMTP_PASS: z.preprocess(emptyToUndefined, z.string().optional()),
  EMAIL_FROM: z.preprocess(emptyToUndefined, z.string().optional()),
  VALIDATION_CODE_LENGTH: z.coerce.number().int().min(4).max(8).default(6),
  VALIDATION_CODE_EXPIRATION_MINUTES: z.coerce.number().int().min(1).default(10),
  VALIDATION_CODE_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(5),
  VALIDATION_CODE_BLOCK_MINUTES: z.coerce.number().int().min(1).default(15),
  NOTIFICATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(3),
  NOTIFICATION_RETRY_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(5),
  DEFAULT_COUNTRY_CODE: z.string().regex(/^\d{1,4}$/).default("55"),
  DEFAULT_NOTIFICATION_CHANNEL: z.enum(["whatsapp", "email", "both"]).default("whatsapp"),
  ENABLE_EMAIL_FALLBACK: z.coerce.boolean().default(true)
});

export const env = schema.parse(process.env);

function emptyToUndefined(value: unknown) {
  return value === "" ? undefined : value;
}
