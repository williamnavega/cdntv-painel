import { env } from "../env.js";
import { getSettings } from "./settings.service.js";
import { sendEmailNotification } from "./notification.service.js";

export async function sendSystemEmail(input: { to: string; subject: string; text: string; html?: string; allowDefaultBcc?: boolean; sensitive?: boolean }) {
  const result = await sendEmailNotification({
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
    allowDefaultBcc: input.allowDefaultBcc,
    sensitive: input.sensitive,
    metadata: { legacyWrapper: "email.service" }
  });
  if (!result.success) throw new Error(result.error || "Falha ao enviar e-mail");
  return result.response;
}

export async function notifyAdminByEmail(input: { subject: string; text: string; html?: string }) {
  const settings = await getSettings();
  const destination = settings["email.adminNotify"] || env.PANEL_ADMIN_EMAIL;
  if (!destination) return null;
  return sendSystemEmail({ to: destination, ...input });
}
