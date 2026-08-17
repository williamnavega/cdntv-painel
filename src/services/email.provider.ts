import nodemailer from "nodemailer";
import { env } from "../env.js";
import { getSettings, type SettingsMap } from "./settings.service.js";

export type EmailPayload = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  allowDefaultBcc?: boolean;
  bcc?: string[];
};

export function validateEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());
}

export async function sendSmtpEmail(input: EmailPayload, settings?: SettingsMap) {
  const map = settings || await getSettings();
  if ((map["email.enabled"] ?? String(env.MAIL_ENABLED)) !== "true") throw new Error("Envio de e-mail desativado");
  if (!validateEmail(input.to)) throw new Error("e-mail destinatario invalido");

  const host = map["email.smtpHost"] || env.MAIL_HOST || env.EMAIL_SMTP_HOST;
  const user = map["email.smtpUser"] || env.MAIL_USERNAME || env.EMAIL_SMTP_USER;
  const fromAddress = map["email.from"] || env.MAIL_FROM_ADDRESS || env.EMAIL_FROM || user;
  if (!host || !fromAddress) throw new Error("SMTP nao configurado");

  const transporter = nodemailer.createTransport({
    host,
    port: Number(map["email.smtpPort"] || env.MAIL_PORT || env.EMAIL_SMTP_PORT || 587),
    secure: (map["email.smtpSecure"] ?? String(env.MAIL_SECURE ?? env.EMAIL_SMTP_SECURE)) === "true",
    auth: user ? {
      user,
      pass: map["email.smtpPass"] || env.MAIL_PASSWORD || env.EMAIL_SMTP_PASS || ""
    } : undefined
  });

  const bccDefault = splitEmails(map["email.bccDefault"] || env.MAIL_BCC_DEFAULT || "");
  const bcc = [
    ...(input.bcc || []),
    ...((input.allowDefaultBcc ?? true) ? bccDefault : [])
  ].filter(validateEmail);
  const fromName = env.MAIL_FROM_NAME || "Monitor CDN TV";
  return transporter.sendMail({
    from: fromName ? `"${fromName}" <${fromAddress}>` : fromAddress,
    to: input.to,
    bcc: bcc.length ? bcc : undefined,
    subject: input.subject,
    text: input.text,
    html: input.html
  });
}

export function splitEmails(value: string) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
