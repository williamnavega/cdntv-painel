import { query } from "../db/pool.js";
import { fetchCdnPath, fetchChannelPage } from "./cdn-client.service.js";
import { getSmartOrderSettings, normalizeName as normalizeSmartName, smartOrderRankMap } from "./cdn-smart-order.service.js";

export type M3uEntry = {
  info: string;
  url: string;
  name: string;
  group?: string;
};

const scanPaths = [
  "/origin/channel/index",
  "/origin/account/index",
  "/origin/account/playlist",
  "/origin/user/index",
  "/origin/user/playlist"
];

export async function scanCdnForM3uLinks() {
  const found = new Map<string, { url: string; label: string; page: string }>();
  const blocked = await blockedChannelKeys();
  for (const path of scanPaths) {
    try {
      const { html, baseUrl } = await fetchCdnPath(path);
      for (const link of extractLinks(html, baseUrl)) {
        if (isMediaCandidate(link.url) && !isBlockedStream(link.url, link.label, blocked)) {
          found.set(link.url, { ...link, page: path });
        }
      }
      for (const url of extractPlainUrls(html)) {
        if (isMediaCandidate(url) && !isBlockedStream(url, "", blocked)) {
          const absolute = /^https?:\/\//i.test(url) ? url : `http://${url}`;
          found.set(absolute, { url: absolute, label: "Link detectado no player/CDN", page: path });
        }
      }
    } catch {
      // Some CDN panels do not expose every page. Keep scanning the rest.
    }
  }
  try {
    const { metrics, baseUrl } = await fetchChannelPage();
    const payload = metrics as { channels?: Array<Record<string, unknown>> } | null;
    const channels = Array.isArray(payload?.channels) ? payload.channels : [];
    const streamBase = streamBaseFromCdn(baseUrl);
    for (const channel of channels as Array<{ uid?: string; id?: string | number; name?: string; live?: boolean; health?: number; pipes?: unknown }>) {
      if (!channel.uid) continue;
      const uid = String(channel.uid);
      const name = String(channel.name || uid);
      const status = normalizeMetricStatus(channel);
      if (status === "offline" || status === "disabled") continue;
      if (blocked.externalIds.has(uid) || blocked.names.has(normalizeName(name))) continue;
      const quality = preferredQuality(channel.pipes);
      const url = `${streamBase}/${uid}/${quality}/chunks.m3u8`;
      found.set(url, { url, label: name, page: "metrics:auto-stream" });
    }
  } catch {
    // Metrics unavailable; the generic page scan above is still useful.
  }
  return [...found.values()];
}

export async function fetchAndParseM3u(url: string) {
  const response = await fetch(url, { headers: { "User-Agent": "HubISP-CDN-Monitor/1.0", Accept: "audio/x-mpegurl,text/plain,*/*" } });
  const text = await response.text();
  if (!response.ok) throw new Error(`M3U indisponivel: HTTP ${response.status}`);
  return { text, entries: parseM3u(text) };
}

export function parseM3u(content: string): M3uEntry[] {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const entries: M3uEntry[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].startsWith("#EXTINF")) continue;
    const info = lines[index];
    const url = lines[index + 1] && !lines[index + 1].startsWith("#") ? lines[index + 1] : "";
    if (!url) continue;
    entries.push({
      info,
      url,
      name: info.split(",").pop()?.trim() || "Canal sem nome",
      group: info.match(/group-title=["']([^"']+)["']/i)?.[1]
    });
  }
  return entries;
}

export async function buildXuiM3u(sourceUrl: string, options: { stableOnly: boolean; removeOffline: boolean }) {
  if (isSingleStreamUrl(sourceUrl)) return buildFromEntries([singleStreamEntry(sourceUrl, "Stream CDN")], options);
  const { entries } = await fetchAndParseM3u(sourceUrl);
  const normalizedEntries = entries.length ? entries : [singleStreamEntry(sourceUrl, "Stream CDN")];
  return buildFromEntries(normalizedEntries, options);
}

export async function buildUnifiedXuiM3u(options: { stableOnly: boolean; removeOffline: boolean }) {
  const links = await query<{ name: string; source_url: string; provider_name: string | null }>("SELECT name, source_url, provider_name FROM m3u_links WHERE active=true ORDER BY name");
  const all: M3uEntry[] = [];
  const errors: Array<{ name: string; error: string }> = [];
  for (const link of links.rows) {
    try {
      if (isSingleStreamUrl(link.source_url)) {
        all.push(singleStreamEntry(link.source_url, link.name, link.provider_name || undefined));
        continue;
      }
      const parsed = await fetchAndParseM3u(link.source_url);
      all.push(...(parsed.entries.length ? parsed.entries : [singleStreamEntry(link.source_url, link.name, link.provider_name || undefined)]));
    } catch (error) {
      errors.push({ name: link.name, error: error instanceof Error ? error.message : "erro desconhecido" });
      all.push(singleStreamEntry(link.source_url, link.name, link.provider_name || undefined));
    }
  }
  const unique = new Map<string, M3uEntry>();
  for (const entry of all) unique.set(entry.url, entry);
  const output = await buildFromEntries(await sortM3uEntries([...unique.values()]), options);
  return { ...output, sources: links.rowCount, errors };
}

export async function buildAutomaticCdnM3u(options: { stableOnly: boolean; removeOffline: boolean; activeOnly?: boolean }) {
  const { metrics, baseUrl } = await fetchChannelPage();
  const payload = metrics as { channels?: Array<Record<string, unknown>> } | null;
  const channels = Array.isArray(payload?.channels) ? payload.channels : [];
  const streamBase = streamBaseFromCdn(baseUrl);
  const blocked = await blockedChannelKeys();
  const entries: M3uEntry[] = [];
  for (const channel of channels) {
    const uid = String(channel.uid || "");
    const name = String(channel.name || uid);
    if (!uid || !name) continue;
    if (blocked.externalIds.has(uid) || blocked.names.has(normalizeName(name))) continue;
    const status = normalizeMetricStatus(channel);
    if (status === "offline" || status === "disabled") continue;
    if (options.stableOnly && status !== "stable") continue;
    if (options.removeOffline && status === "unstable") continue;
    const quality = preferredQuality(channel.pipes);
    const url = `${streamBase}/${uid}/${quality}/chunks.m3u8`;
    const group = groupName(channel.group);
    entries.push({ name, group, url, info: `#EXTINF:-1 tvg-id="${escapeM3u(uid)}" tvg-name="${escapeM3u(name)}" group-title="${escapeM3u(group)}",${name}` });
  }
  const sortedEntries = await sortM3uEntries(entries);
  return {
    total: channels.length,
    exported: sortedEntries.length,
    content: ["#EXTM3U", ...sortedEntries.flatMap((entry) => [entry.info, entry.url])].join("\n") + "\n",
    streamBase
  };
}

async function buildFromEntries(entries: M3uEntry[], options: { stableOnly: boolean; removeOffline: boolean }) {
  const statuses = await channelStatusMap();
  const blocked = await blockedChannelKeys();
  const filtered = entries.filter((entry) => {
    if (isBlockedStream(entry.url, entry.name, blocked)) return false;
    const status = statuses.get(normalizeName(entry.name));
    if (status === "offline" || status === "disabled") return false;
    if (options.stableOnly) return status === "stable";
    if (options.removeOffline) return status !== "unstable" && status !== "offline" && status !== "disabled";
    return true;
  });
  const sorted = await sortM3uEntries(filtered);
  return {
    total: entries.length,
    exported: sorted.length,
    content: ["#EXTM3U", ...sorted.flatMap((entry) => [entry.info, entry.url])].join("\n") + "\n"
  };
}

async function sortM3uEntries(entries: M3uEntry[]) {
  const settings = await getSmartOrderSettings().catch(() => ({ enabled: false }));
  if (!settings.enabled) return entries;
  const ranks = await smartOrderRankMap().catch(() => new Map<string, number>());
  if (!ranks.size) return entries;
  return [...entries].sort((a, b) => {
    const rankA = ranks.get(normalizeSmartName(a.name)) ?? Number.MAX_SAFE_INTEGER;
    const rankB = ranks.get(normalizeSmartName(b.name)) ?? Number.MAX_SAFE_INTEGER;
    return rankA - rankB || normalizeSmartName(a.name).localeCompare(normalizeSmartName(b.name), "pt-BR");
  });
}

async function disabledChannelKeys() {
  const rows = await query<{ name: string; external_id: string | null }>(
    `SELECT c.name, c.external_id
     FROM disabled_channels d
     JOIN channels c ON c.id=d.channel_id
     WHERE d.status='disabled'`
  );
  return {
    names: new Set(rows.rows.map((row) => normalizeName(row.name))),
    externalIds: new Set(rows.rows.map((row) => row.external_id).filter(Boolean) as string[])
  };
}

async function blockedChannelKeys() {
  const disabled = await disabledChannelKeys();
  const offline = await query<{ name: string; external_id: string | null }>(
    "SELECT name, external_id FROM channels WHERE normalized_status IN ('offline','disabled')"
  );
  return {
    names: new Set([...disabled.names, ...offline.rows.map((row) => normalizeName(row.name))]),
    externalIds: new Set([...disabled.externalIds, ...offline.rows.map((row) => row.external_id).filter(Boolean) as string[]])
  };
}

function normalizeMetricStatus(channel: Record<string, unknown>) {
  const live = Boolean(channel.live);
  const health = Number(channel.health || 0);
  const bitrate = metricBitrateKbps(channel);
  if (!live) return "disabled";
  return health > 49 ? "stable" : Number(bitrate || 0) <= 0 ? "offline" : "unstable";
}

function metricBitrateKbps(channel: Record<string, unknown>) {
  const pipes = channel.pipes as Record<string, { out?: { bitrate?: number } }> | undefined;
  if (!pipes || typeof pipes !== "object") return null;
  return Math.round(Object.values(pipes).reduce((sum, pipe) => sum + Number(pipe?.out?.bitrate || 0), 0) / 1000);
}

function isBlockedStream(url: string, name: string, blocked: { names: Set<string>; externalIds: Set<string> }) {
  const uid = streamUid(url);
  if (uid && blocked.externalIds.has(uid)) return true;
  return Boolean(name && blocked.names.has(normalizeName(name)));
}

function streamUid(url: string) {
  try {
    const parsed = new URL(/^https?:\/\//i.test(url) ? url : `http://${url}`);
    return parsed.pathname.split("/").filter(Boolean)[0] || "";
  } catch {
    const match = url.match(/45\.\d+\.\d+\.\d+(?::\d+)?\/([^/?#]+)/i);
    return match?.[1] || "";
  }
}

function singleStreamEntry(url: string, name: string, group = "CDN TV"): M3uEntry {
  return { name, group, url, info: `#EXTINF:-1 tvg-name="${escapeM3u(name)}" group-title="${escapeM3u(group)}",${name}` };
}

function streamBaseFromCdn(baseUrl: string) {
  const parsed = new URL(baseUrl);
  parsed.port = "1923";
  parsed.pathname = "";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

function preferredQuality(pipes: unknown) {
  if (!pipes || typeof pipes !== "object") return "720p";
  const keys = Object.keys(pipes as Record<string, unknown>);
  return keys.find((key) => /720p/i.test(key)) || keys.find((key) => !/^a$/i.test(key)) || keys[0] || "720p";
}

function groupName(value: unknown) {
  const group = String(value || "").trim();
  if (!group) return "CDN TV";
  const known: Record<string, string> = {
    "1": "Canais",
    "2": "Abertos",
    "3": "Variedades"
  };
  return known[group] || `Grupo ${group}`;
}

function escapeM3u(value: string) {
  return String(value).replace(/"/g, "'");
}

async function channelStatusMap() {
  const rows = await query<{ name: string; normalized_status: string }>("SELECT name, normalized_status FROM channels");
  return new Map(rows.rows.map((row) => [normalizeName(row.name), row.normalized_status]));
}

function extractLinks(html: string, baseUrl: string) {
  const links: Array<{ url: string; label: string }> = [];
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = match[1];
    const label = text(match[2]) || href;
    try {
      links.push({ url: new URL(href, baseUrl).toString(), label });
    } catch {
      // Ignore malformed hrefs from the source panel.
    }
  }
  return links;
}

function extractPlainUrls(html: string) {
  return [...html.matchAll(/https?:\/\/[^\s"'<>]+|45\.\d+\.\d+\.\d+[^\s"'<>]*/gi)].map((match) => match[0].replace(/[),;]+$/, ""));
}

function isMediaCandidate(value: string) {
  const lower = value.toLowerCase();
  if (/m3u|playlist|get\.php|type=m3u|output=m3u|\.ts(?:\?|$)|\.m3u8?(?:\?|$)|stream|live|playground|saida|saída|output/.test(lower)) return true;
  if (/^(?:https?:\/\/)?45\./.test(lower)) {
    try {
      const parsed = new URL(/^https?:\/\//i.test(value) ? value : `http://${value}`);
      return parsed.port !== "8089" && parsed.pathname !== "/" && !/^\/(?:origin|aaa|assets)\b/.test(parsed.pathname);
    } catch {
      return false;
    }
  }
  return false;
}

function isSingleStreamUrl(value: string) {
  return /\.m3u8?(?:\?|$)|\/chunks\.m3u8(?:\?|$)|\.ts(?:\?|$)|\/live\/|\/stream\//i.test(value);
}

function normalizeName(name: string) {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function text(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
