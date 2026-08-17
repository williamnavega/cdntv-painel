import { env } from "../env.js";
import { normalizePhone, validatePhone, type ProviderResult } from "./evolution-whatsapp.provider.js";

export async function sendExternalWhatsappText(number: string, message: string): Promise<ProviderResult> {
  if (!env.EXTERNAL_SEND_URL || !env.EXTERNAL_SEND_TOKEN) throw new Error("EXTERNAL_SEND_URL/TOKEN ausentes");
  const recipient = normalizePhone(number);
  if (!validatePhone(recipient)) throw new Error("telefone invalido para WhatsApp");
  const response = await fetch(env.EXTERNAL_SEND_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.EXTERNAL_SEND_TOKEN}` },
    body: JSON.stringify({ phone: recipient, message, type: "text" })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`External Send falhou: HTTP ${response.status}`);
  return {
    provider: "external_send",
    response: payload,
    providerMessageId: extractProviderMessageId(payload)
  };
}

function extractProviderMessageId(payload: unknown) {
  if (!payload || typeof payload !== "object") return undefined;
  const data = payload as Record<string, unknown>;
  return String(data.id || data.messageId || data.message_id || "") || undefined;
}
