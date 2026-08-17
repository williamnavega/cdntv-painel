export type NormalizedStatus = "stable" | "unstable" | "offline" | "disabled" | "unknown";

export interface ParsedChannel {
  externalId: string;
  uid?: string | null;
  number: number | null;
  name: string;
  contentType: string | null;
  rawStatus: string;
  normalizedStatus: NormalizedStatus;
  bitrateKbps: number | null;
  runtime: string | null;
  logoUrl: string | null;
}

export function normalizeStatus(raw: string, bitrateKbps?: number | null): NormalizedStatus {
  const status = raw.trim().toLowerCase();
  if (["stable", "estável", "estavel"].includes(status)) return "stable";
  if (["unstable", "instável", "instavel"].includes(status)) return typeof bitrateKbps === "number" && bitrateKbps <= 0 ? "offline" : "unstable";
  if (["desligado", "disabled"].includes(status)) return "disabled";
  if (["offline", "sem resposta", "down"].includes(status)) return "offline";
  return "unknown";
}

function parseBitrate(value: string) {
  const match = value.match(/(\d+)/);
  return match ? Number(match[1]) : null;
}

export function parseChannelHtml(html: string, baseUrl: string): ParsedChannel[] {
  const rowMatches = html.match(/<tr\b[^>]*data-key=["'][^"']+["'][\s\S]*?<\/tr>/gi) || [];
  if (!rowMatches.length) throw new Error("Layout CDN inesperado: tabela #channel-grid sem linhas data-key");

  return rowMatches.map((row): ParsedChannel | null => {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => match[1] || "");
    const externalId = attr(row, "data-key") || attr(cells[8] || "", "data-id");
    const numberText = text(cells[0] || "");
    const name = text(cells[2] || "");
    const logoPath = attr(cells[1] || "", "src");
    const rawStatus = text(cells[4] || "");
    const bitrateKbps = parseBitrate(text(cells[5] || ""));
    if (!externalId || !name) return null;
    return {
      externalId,
      uid: null,
      number: numberText ? Number(numberText) : null,
      name,
      contentType: text(cells[3] || "") || null,
      rawStatus,
      normalizedStatus: normalizeStatus(rawStatus, bitrateKbps),
      bitrateKbps,
      runtime: text(cells[6] || "") || null,
      logoUrl: logoPath ? new URL(logoPath, baseUrl).toString() : null
    };
  }).filter((row): row is ParsedChannel => Boolean(row));
}

export function parseChannelsFromMetrics(html: string, metricsPayload: unknown, baseUrl = ""): ParsedChannel[] {
  const numberName = parseChannelsNumberName(html);
  const logos = parseChannelLogos(html);
  const channels = Array.isArray((metricsPayload as { channels?: unknown[] })?.channels)
    ? (metricsPayload as { channels: Record<string, unknown>[] }).channels
    : [];
  if (!channels.length) throw new Error("API CDN metrics sem canais");

  return channels.map((channel) => {
    const id = String(channel.id || "");
    const uid = String(channel.uid || "") || null;
    const mapped = numberName[id];
    const live = Boolean(channel.live);
    const health = Number(channel.health || 0);
    const bitrateKbps = bitrateFromMetrics(channel);
    const normalizedStatus: NormalizedStatus = !live ? "disabled" : health > 49 ? "stable" : Number(bitrateKbps || 0) <= 0 ? "offline" : "unstable";
    return {
      externalId: id,
      uid,
      number: mapped?.number ?? null,
      name: String(mapped?.name || channel.name || id),
      contentType: "AudioVideo",
      rawStatus: normalizedStatus === "stable" ? "Stable" : normalizedStatus === "unstable" ? "Unstable" : normalizedStatus === "offline" ? "Unstable 0 kbps" : "Desligado",
      normalizedStatus,
      bitrateKbps,
      runtime: runtimeFromHealthStart(channel.health_start_time),
      logoUrl: logos[id] ? new URL(logos[id], baseUrl).toString() : null
    } satisfies ParsedChannel;
  }).filter((channel) => channel.externalId && channel.name);
}

function attr(html: string, name: string) {
  const match = html.match(new RegExp(`${name}=["']([^"']+)["']`, "i"));
  return match?.[1]?.trim() || null;
}

function text(html: string) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function parseChannelsNumberName(html: string): Record<string, { number: number | null; name: string }> {
  const match = html.match(/channelsNumberName\s*=\s*(\{[\s\S]*?\});/);
  if (!match?.[1]) return {};
  try {
    return JSON.parse(match[1]) as Record<string, { number: number | null; name: string }>;
  } catch {
    return {};
  }
}

function parseChannelLogos(html: string): Record<string, string> {
  const rows = html.match(/<tr\b[^>]*data-key=["'][^"']+["'][\s\S]*?<\/tr>/gi) || [];
  const logos: Record<string, string> = {};
  for (const row of rows) {
    const id = attr(row, "data-key");
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => match[1] || "");
    const src = attr(cells[1] || "", "src");
    if (id && src && !/avatar|favicon/i.test(src)) logos[id] = src;
  }
  return logos;
}

function bitrateFromMetrics(channel: Record<string, unknown>) {
  const pipes = channel.pipes as Record<string, { out?: { bitrate?: number } }> | undefined;
  if (!pipes || typeof pipes !== "object") return null;
  const total = Object.values(pipes).reduce((sum, pipe) => sum + Number(pipe?.out?.bitrate || 0), 0);
  return Math.round(total / 1000);
}

function runtimeFromHealthStart(value: unknown) {
  const start = Number(value);
  if (!start) return null;
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - start);
  const h = Math.floor(seconds / 3600).toString().padStart(2, "0");
  const m = Math.floor((seconds % 3600) / 60).toString().padStart(2, "0");
  const s = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${h}:${m}:${s}`;
}
