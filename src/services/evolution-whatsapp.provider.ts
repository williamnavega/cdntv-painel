import { env } from "../env.js";
import { getSettings, type SettingsMap } from "./settings.service.js";

export type ProviderResult = {
  provider: string;
  response: unknown;
  providerMessageId?: string;
};

export function normalizePhone(phone: string, countryCode = env.DEFAULT_COUNTRY_CODE) {
  const digits = String(phone || "").replace("@s.whatsapp.net", "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith(countryCode)) return digits;
  if (countryCode === "55" && (digits.length === 10 || digits.length === 11)) return `${countryCode}${digits}`;
  return digits;
}

export function validatePhone(phone: string) {
  const digits = normalizePhone(phone);
  return /^\d{10,15}$/.test(digits);
}

export function buildEvolutionPayload(number: string, message: string) {
  return {
    number: normalizePhone(number),
    textMessage: { text: message },
    linkPreview: false
  };
}

export async function sendEvolutionText(number: string, message: string, settings?: SettingsMap): Promise<ProviderResult> {
  const map = settings || await getSettings();
  const enabled = (map["evolution.enabled"] ?? String(env.EVOLUTION_ENABLED)) === "true";
  if (!enabled) throw new Error("Evolution API desativada");
  const server = map["whatsapp.evolutionServer"] || env.EVOLUTION_API_URL;
  const instanceName = map["whatsapp.instanceName"] || env.EVOLUTION_INSTANCE || env.WHATSAPP_CONNECTION_NAME;
  const token = map["whatsapp.instanceToken"] || env.EVOLUTION_API_KEY || env.WHATSAPP_CONNECTION_ID;
  if (!server || !token || !instanceName) throw new Error("dados Evolution API ausentes");
  const recipient = normalizePhone(number);
  if (!validatePhone(recipient)) throw new Error("telefone invalido para WhatsApp");

  const response = await fetch(`${server.replace(/\/$/, "")}/message/sendText/${encodeURIComponent(instanceName)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: token },
    body: JSON.stringify(buildEvolutionPayload(recipient, message))
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(handleEvolutionError(response.status, payload));
  return {
    provider: "evolution",
    response: payload,
    providerMessageId: extractProviderMessageId(payload)
  };
}

function handleEvolutionError(status: number, payload: unknown) {
  const detail = typeof payload === "object" && payload && "message" in payload ? String((payload as { message?: unknown }).message) : "";
  const suffix = detail ? `: ${detail}` : "";
  return `Evolution API falhou: HTTP ${status}${suffix}`;
}

function extractProviderMessageId(payload: unknown) {
  if (!payload || typeof payload !== "object") return undefined;
  const data = payload as Record<string, unknown>;
  const key = data.key && typeof data.key === "object" ? data.key as Record<string, unknown> : null;
  return String(data.id || data.messageId || key?.id || "") || undefined;
}
