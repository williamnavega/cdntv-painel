import { createCdnSessionFromConfig, fetchCdnPathWithSession, type CdnSession } from "./cdn-client.service.js";
import { parseChannelHtml, parseChannelsFromMetrics } from "./cdn-parser.service.js";
import { createCdnStreamWithSession, fetchCdnChannelStreamsWithSession, inferStreamType, updateCdnStreamWithSession } from "./cdn-streams.service.js";
import { assertGroupIsAvailable, nextAvailableGroup } from "./m3u-bulk.service.js";
import type { CdnProviderChannel, CdnProviderCredentials, CdnProviderInterface } from "./cdn-provider.interface.js";

export class CdntvWebProvider implements CdnProviderInterface {
  private session: CdnSession | null = null;

  constructor(private readonly credentials: CdnProviderCredentials) {}

  async login() {
    this.session = await createCdnSessionFromConfig(this.credentials);
  }

  async listChannels() {
    const session = await this.ensureSession();
    const channelPage = await fetchCdnPathWithSession(session, "/origin/channel/index");
    const metricsResponse = await fetchCdnPathWithSession(session, "/origin/channel/metrics", {
      headers: { "X-Requested-With": "XMLHttpRequest", Accept: "application/json,text/plain,*/*" },
      okStatuses: [404, 500]
    }).catch(() => null);
    let metrics: unknown = null;
    if (metricsResponse?.html?.trim().startsWith("{")) {
      metrics = JSON.parse(metricsResponse.html);
    }
    const channels = metrics ? parseChannelsFromMetrics(channelPage.html, metrics, channelPage.baseUrl) : parseChannelHtml(channelPage.html, channelPage.baseUrl);
    return channels.map((channel) => ({
      externalId: channel.externalId,
      uid: channel.uid || null,
      outputUrl: channel.uid ? outputUrlForUid(channelPage.baseUrl, channel.uid) : null,
      number: channel.number,
      name: channel.name,
      normalizedStatus: channel.normalizedStatus,
      rawStatus: channel.rawStatus,
      bitrateKbps: channel.bitrateKbps,
      group: null,
      logoUrl: channel.logoUrl
    })) satisfies CdnProviderChannel[];
  }

  async getChannel(externalId: string) {
    const channels = await this.listChannels();
    return channels.find((channel) => channel.externalId === externalId) || null;
  }

  async createChannel(input: { name: string; number?: number | null; logoUrl?: string | null; streamUrl: string; streamType?: string; group?: string }): Promise<{ externalId: string }> {
    const session = await this.ensureSession();
    const before = await this.listChannels();
    const createPath = "/origin/channel/create";
    const page = await fetchCdnPathWithSession(session, createPath);
    const form = page.html.match(/<form\b[\s\S]*?<\/form>/i)?.[0] || page.html;
    const params = formParams(form);
    params.set("Channel[name]", input.name.trim());
    params.set("Channel[number]", String(nextSafeChannelNumber(before, input.number)));
    params.set("Channel[packetizer]", params.get("Channel[packetizer]") || "nep2");
    params.set("Channel[failover]", params.get("Channel[failover]") || "disabled");
    params.set("Channel[analyzer]", "0");
    if (!params.has("Channel[tvgid]")) params.set("Channel[tvgid]", "");
    if (params.has("Channel[logo]")) params.set("Channel[logo]", input.logoUrl || params.get("Channel[logo]") || "");
    else params.set("Channel[logo]", input.logoUrl || "");
    if (!params.has("Channel[poster]")) params.set("Channel[poster]", "");
    if (!params.has("Channel[switchingSensibility]")) params.set("Channel[switchingSensibility]", "");

    const response = await fetchCdnPathWithSession(session, createPath, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
      okStatuses: [200, 302, 303]
    });
    if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(response.html)) {
      throw new Error(`CDN rejeitou criacao do canal ${input.name}`);
    }
    const after = await this.listChannels();
    const created = findCreatedChannel(before, after, input.name);
    if (!created) throw new Error(`Canal ${input.name} nao apareceu na CDN destino apos criacao`);
    if (input.logoUrl) await this.uploadChannelLogo(created.externalId, input.logoUrl);
    await this.updateChannelStream(created.externalId, input);
    await this.enableChannel(created.externalId);
    return { externalId: created.externalId };
  }

  async updateChannelStream(externalId: string, input: { streamUrl: string; streamType?: string; group?: string }) {
    const session = await this.ensureSession();
    const oldStreams = await fetchCdnChannelStreamsWithSession(session, externalId);
    const existing = oldStreams.find((stream) => normalizeStreamUri(stream.uri) === normalizeStreamUri(input.streamUrl));
    if (existing) return { group: existing.group, oldStreams };
    const replacement = preferredReplacementStream(oldStreams);
    if (replacement) {
      // A CDN 191 rejeita a criacao de segundo input em varios canais com entrada existente; substituir preserva backup e evita group duplicado.
      await this.enableChannel(externalId);
      const updated = await updateCdnStreamWithSession(session, externalId, replacement.id, {
        uri: input.streamUrl,
        type: input.streamType || inferStreamType(input.streamUrl),
        group: replacement.group || input.group || "1"
      });
      await this.enableChannel(externalId);
      return { group: updated.group, oldStreams };
    }
    const group = nextAvailableGroup(oldStreams, input.group || "1");
    assertGroupIsAvailable(oldStreams, group);
    await this.enableChannel(externalId);
    await createCdnStreamWithSession(session, externalId, {
      uri: input.streamUrl,
      type: input.streamType || inferStreamType(input.streamUrl),
      group
    });
    await this.enableChannel(externalId);
    return { group, oldStreams };
  }

  async enableChannel(externalId: string): Promise<void> {
    const session = await this.ensureSession();
    const id = String(externalId || "").trim();
    if (!/^\d+$/.test(id)) throw new Error("ID do canal CDN invalido para ativacao");
    const response = await fetchCdnPathWithSession(session, `/origin/channel/turn-on?id=${encodeURIComponent(id)}`, {
      method: "POST",
      headers: { "X-Requested-With": "XMLHttpRequest" },
      okStatuses: [200, 302, 303]
    });
    if (/Faça login|Nome de Usuário|login-form/i.test(response.html)) throw new Error("Sessao CDN nao autenticada ao ativar canal");
    if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(response.html)) {
      throw new Error("CDN rejeitou ativacao do canal destino");
    }
  }

  async disableChannel(): Promise<void> {
    throw new Error("Desativar canal na CDN destino ainda bloqueado ate auditoria do endpoint real");
  }

  async listGroups(externalId: string) {
    return fetchCdnChannelStreamsWithSession(await this.ensureSession(), externalId);
  }

  async uploadChannelLogo(externalId: string, logoUrl: string) {
    const session = await this.ensureSession();
    const id = String(externalId || "").trim();
    if (!/^\d+$/.test(id)) throw new Error("ID do canal CDN invalido para upload de logo");
    const url = String(logoUrl || "").trim();
    if (!url) return { ok: false, skipped: "logo vazio" };

    const logoResponse = await fetch(url, {
      headers: {
        "User-Agent": "HubISP-CDN-Monitor/1.0",
        Cookie: session.jar.header()
      }
    });
    if (!logoResponse.ok) throw new Error(`Logo origem indisponivel: HTTP ${logoResponse.status}`);
    const bytes = await logoResponse.arrayBuffer();
    if (!bytes.byteLength) throw new Error("Logo origem vazio");
    const contentType = logoResponse.headers.get("content-type") || contentTypeFromUrl(url);
    const form = new FormData();
    form.set("ChannelImageUpload[logo]", new Blob([bytes], { type: contentType }), filenameFromUrl(url));
    const uploadUrl = new URL(`/origin/channel/upload?id=${encodeURIComponent(id)}&file=logo`, session.baseUrl);
    const response = await fetch(uploadUrl, {
      method: "POST",
      redirect: "manual",
      headers: {
        "User-Agent": "HubISP-CDN-Monitor/1.0",
        Cookie: session.jar.header(),
        Referer: uploadUrl.toString()
      },
      body: form
    });
    const html = await response.text();
    if (![200, 302, 303].includes(response.status)) throw new Error(`Upload de logo CDN falhou: HTTP ${response.status}`);
    if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(html)) throw new Error("CDN rejeitou upload do logo");
    return { ok: true };
  }

  async testConnection() {
    try {
      const channels = await this.listChannels();
      return { ok: true, channels: channels.length };
    } catch (error) {
      return { ok: false, channels: 0, error: error instanceof Error ? error.message : "erro desconhecido" };
    }
  }

  private async ensureSession() {
    if (!this.session) await this.login();
    if (!this.session) throw new Error("Sessao CDN destino nao inicializada");
    return this.session;
  }
}

function outputUrlForUid(baseUrl: string, uid: string) {
  const parsed = new URL(baseUrl);
  parsed.port = "1923";
  parsed.pathname = `/${uid}/720p/chunks.m3u8`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function nextChannelNumber(channels: CdnProviderChannel[]) {
  const max = channels.reduce((value, channel) => Math.max(value, Number(channel.number || 0)), 0);
  return max + 1;
}

function nextSafeChannelNumber(channels: CdnProviderChannel[], desired?: number | null) {
  const used = new Set(channels.map((channel) => Number(channel.number || 0)).filter((number) => Number.isFinite(number) && number > 0));
  const requested = Number(desired || 0);
  if (requested > 0 && !used.has(requested)) return requested;
  let candidate = nextChannelNumber(channels);
  while (used.has(candidate)) candidate += 1;
  return candidate;
}

function findCreatedChannel(before: CdnProviderChannel[], after: CdnProviderChannel[], name: string) {
  const beforeIds = new Set(before.map((channel) => channel.externalId));
  const normalized = normalizeName(name);
  return after.find((channel) => !beforeIds.has(channel.externalId) && normalizeName(channel.name) === normalized)
    || after.find((channel) => normalizeName(channel.name) === normalized)
    || null;
}

function normalizeStreamUri(value: string) {
  return String(value || "").trim().replace(/\/+$/, "").toLowerCase();
}

function preferredReplacementStream(streams: Array<{ id: string; group?: string | null; video?: string | null; audio?: string | null; uri?: string | null }>) {
  return [...streams]
    .filter((stream) => /^\d+$/.test(String(stream.id || "")))
    .sort((a, b) => replacementPriority(a) - replacementPriority(b) || Number(a.group || 9999) - Number(b.group || 9999) || Number(a.id) - Number(b.id))[0] || null;
}

function replacementPriority(stream: { video?: string | null; audio?: string | null; uri?: string | null }) {
  const value = `${stream.video || ""} ${stream.audio || ""} ${stream.uri || ""}`.toLowerCase();
  if (/\b720p\b/.test(value)) return 0;
  if (/\b1080p\b|\bfhd\b/.test(value)) return 1;
  if (/\b480p\b/.test(value)) return 2;
  if (/\b360p\b/.test(value)) return 3;
  return 4;
}

function normalizeName(value: string) {
  return String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function filenameFromUrl(value: string) {
  const pathname = new URL(value).pathname;
  const filename = pathname.split("/").filter(Boolean).pop() || "logo.png";
  return /\.[a-z0-9]{2,5}$/i.test(filename) ? filename : `${filename}.png`;
}

function contentTypeFromUrl(value: string) {
  const pathname = new URL(value).pathname.toLowerCase();
  if (pathname.endsWith(".jpg") || pathname.endsWith(".jpeg")) return "image/jpeg";
  if (pathname.endsWith(".webp")) return "image/webp";
  if (pathname.endsWith(".gif")) return "image/gif";
  return "image/png";
}

function formParams(form: string) {
  const params = new URLSearchParams();
  for (const input of form.match(/<input\b[^>]*>/gi) || []) {
    const name = attr(input, "name");
    const type = (attr(input, "type") || "text").toLowerCase();
    if (!name || type === "file" || type === "checkbox") continue;
    params.append(name, attr(input, "value") || "");
  }
  for (const select of form.match(/<select\b[\s\S]*?<\/select>/gi) || []) {
    const name = attr(select, "name");
    if (!name) continue;
    const selected = select.match(/<option\b[^>]*selected[^>]*>/i)?.[0] || select.match(/<option\b[^>]*>/i)?.[0];
    params.append(name, attr(selected || "", "value") || "");
  }
  for (const textarea of form.match(/<textarea\b[\s\S]*?<\/textarea>/gi) || []) {
    const name = attr(textarea, "name");
    if (!name) continue;
    params.append(name, textarea.match(/<textarea\b[^>]*>([\s\S]*?)<\/textarea>/i)?.[1]?.trim() || "");
  }
  return params;
}

function attr(html: string, name: string) {
  return html.match(new RegExp(`${name}=["']([^"']*)["']`, "i"))?.[1] || "";
}
