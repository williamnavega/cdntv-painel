import { createCdnSession, fetchCdnPathWithSession, type CdnSession } from "./cdn-client.service.js";

export type CdnStream = {
  id: string;
  group: string;
  typeLabel: string;
  enabled: boolean;
  uri: string;
  multicast: string;
  pids: string;
  video: string;
  audio: string;
  updateHref?: string;
  deleteHref?: string;
};

export type DuplicateStreamCandidate = CdnStream & {
  duplicateReason: string;
  keep: boolean;
};

const typeLabels: Record<string, string> = {
  pulledmpts: "Pulled MPTS over HTTP",
  pulledsrt: "Pulled MPTS over SRT",
  pulledrtmp: "Pulled RTMP",
  pulledrtsp: "Pulled RTSP",
  pulledhls: "Pulled HLS",
  pulleddash: "Pulled DASH",
  pulledshoutcast: "Pulled ICE/SHOUT",
  pushedsrt: "Pushed MPTS over SRT",
  pushedmpts: "Pushed MPTS over RTP/UDP"
};

export function inferStreamType(uri: string) {
  const value = uri.trim().toLowerCase();
  if (/^rtmp:\/\//.test(value)) return "pulledrtmp";
  if (/^rtsp:\/\//.test(value)) return "pulledrtsp";
  if (/^srt:\/\//.test(value)) return "pulledsrt";
  if (/^(udp|rtp):\/\//.test(value)) return "pushedmpts";
  if (/\.m3u8(?:[?#]|$)|\/hls(?:\/|$)|format=hls|output=hls/.test(value)) return "pulledhls";
  if (/\.mpd(?:[?#]|$)|\/dash(?:\/|$)|format=dash|output=dash/.test(value)) return "pulleddash";
  if (/shoutcast|icecast|\.pls(?:[?#]|$)/.test(value)) return "pulledshoutcast";
  return "pulledmpts";
}

export function streamTypeLabel(type: string) {
  return typeLabels[type] || type;
}

export async function fetchCdnChannelStreams(channelExternalId: string) {
  return fetchCdnChannelStreamsWithSession(await createCdnSession(), channelExternalId);
}

export async function fetchCdnChannelStreamsWithSession(session: CdnSession, channelExternalId: string) {
  const { html } = await fetchCdnPathWithSession(session, `/origin/channel/view?id=${encodeURIComponent(channelExternalId)}`);
  const visibleStreams = parseChannelStreamsOrThrow(html);
  const hiddenStreams = await fetchHiddenCdnStreamsWithSession(session, channelExternalId).catch(() => []);
  return mergeStreams(visibleStreams, hiddenStreams);
}

function parseChannelStreamsOrThrow(html: string) {
  const streams = parseCdnStreams(html);
  if (!streams.length && /Nenhum resultado foi encontrado|No results found|empty/i.test(html) && /stream-grid|Grupos de Entrada/i.test(html)) {
    return [];
  }
  if (!streams.length && /Grupos de Entrada/i.test(html) && /loading-streams|stream-pjax|stream-grid/i.test(html)) {
    throw new Error("Nao foi possivel mapear os grupos de entrada existentes na CDN; aplicacao bloqueada para evitar grupo duplicado");
  }
  return streams;
}

export async function createCdnStream(channelExternalId: string, input: { uri: string; type?: string; group?: string }) {
  return createCdnStreamWithSession(await createCdnSession(), channelExternalId, input);
}

export async function createCdnStreamWithSession(session: CdnSession, channelExternalId: string, input: { uri: string; type?: string; group?: string }) {
  const uri = input.uri.trim();
  const type = input.type || inferStreamType(uri);
  const group = input.group || "1";
  if (!uri) throw new Error("URI do fluxo obrigatoria");

  const path = `/origin/channel/create-stream?ch_id=${encodeURIComponent(channelExternalId)}`;
  const formPage = await fetchCdnPathWithSession(session, path);
  const params = formParams(formPage.html);
  params.set("Stream[type]", type);
  params.set("Stream[uri]", uri);
  params.set("Stream[group]", group);
  if (!params.has("Stream[miface]")) params.set("Stream[miface]", "");
  if (!params.has("Stream[pid]")) params.set("Stream[pid]", "");
  if (!params.has("Stream[vpid]")) params.set("Stream[vpid]", "");
  if (!params.has("Stream[apid]")) params.set("Stream[apid]", "");
  if (!params.has("Stream[vslot]")) params.set("Stream[vslot]", "");
  if (!params.has("Stream[aslot]")) params.set("Stream[aslot]", "");
  params.delete("Stream[vslot][]");
  params.delete("Stream[aslot][]");
  params.set("Stream[vslot][]", "720p");
  params.set("Stream[aslot][]", "720p");

  const { html } = await fetchCdnPathWithSession(session, path, {
    method: "POST",
    okStatuses: [200, 302, 303],
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest"
    },
    body: params
  });
  if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(html)) {
    throw new Error("CDN rejeitou o grupo de entrada; valide URI, tipo e grupo");
  }
  const after = await pollCdnStreams(session, channelExternalId, uri);
  const persisted = after.find((stream) => normalizeStreamUri(stream.uri) === normalizeStreamUri(uri));
  if (!persisted) {
    throw new Error("CDN redirecionou, mas o fluxo nao apareceu no canal destino; aplicacao bloqueada para evitar falso sucesso");
  }
  return { ok: true, type, typeLabel: streamTypeLabel(type), group: persisted.group || group };
}

export async function updateCdnStreamWithSession(session: CdnSession, channelExternalId: string, streamId: string, input: { uri: string; type?: string; group?: string }) {
  const channelId = String(channelExternalId || "").trim();
  const id = String(streamId || "").trim();
  const uri = input.uri.trim();
  const type = input.type || inferStreamType(uri);
  const group = input.group || "1";
  if (!/^\d+$/.test(channelId) || !/^\d+$/.test(id)) throw new Error("ID de canal/entrada CDN invalido para atualizar fluxo");
  if (!uri) throw new Error("URI do fluxo obrigatoria");

  const path = `/origin/channel/update-stream?id=${encodeURIComponent(id)}&ch_id=${encodeURIComponent(channelId)}`;
  const formPage = await fetchCdnPathWithSession(session, path);
  const params = formParams(formPage.html);
  if (!params.get("Stream[uri]")) throw new Error(`Formulario da entrada ${id} nao contem URI para atualizacao`);
  params.set("Stream[type]", type);
  params.set("Stream[uri]", uri);
  params.set("Stream[group]", group);
  if (!params.has("Stream[miface]")) params.set("Stream[miface]", "");
  if (!params.has("Stream[pid]")) params.set("Stream[pid]", "");
  if (!params.has("Stream[vpid]")) params.set("Stream[vpid]", "");
  if (!params.has("Stream[apid]")) params.set("Stream[apid]", "");
  params.delete("Stream[vslot][]");
  params.delete("Stream[aslot][]");
  params.set("Stream[vslot][]", "720p");
  params.set("Stream[aslot][]", "720p");

  const { html } = await fetchCdnPathWithSession(session, path, {
    method: "POST",
    okStatuses: [200, 302, 303],
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest"
    },
    body: params
  });
  if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(html)) {
    throw new Error("CDN rejeitou a atualizacao do grupo de entrada; valide URI, tipo e grupo");
  }
  const after = await pollCdnStreams(session, channelId, uri);
  const persisted = after.find((stream) => stream.id === id && normalizeStreamUri(stream.uri) === normalizeStreamUri(uri))
    || after.find((stream) => normalizeStreamUri(stream.uri) === normalizeStreamUri(uri));
  if (!persisted) {
    throw new Error("CDN redirecionou, mas o fluxo atualizado nao apareceu no canal destino; aplicacao bloqueada para evitar falso sucesso");
  }
  return { ok: true, type, typeLabel: streamTypeLabel(type), group: persisted.group || group };
}

export async function updateCdnStream(channelExternalId: string, streamId: string, input: { uri: string; type?: string; group?: string }) {
  return updateCdnStreamWithSession(await createCdnSession(), channelExternalId, streamId, input);
}

async function pollCdnStreams(session: CdnSession, channelExternalId: string, uri: string) {
  let streams: CdnStream[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    streams = await fetchCdnChannelStreamsWithSession(session, channelExternalId);
    if (streams.some((stream) => normalizeStreamUri(stream.uri) === normalizeStreamUri(uri))) return streams;
    await sleep(1200);
  }
  return streams;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function deleteCdnStream(deleteHref: string) {
  return deleteCdnStreamWithSession(await createCdnSession(), deleteHref);
}

export async function deleteCdnStreamWithSession(session: CdnSession, deleteHref: string) {
  if (!/\/origin\/channel\/delete-stream\b/i.test(deleteHref)) {
    throw new Error("Link de exclusao de entrada invalido");
  }
  const { html } = await fetchCdnPathWithSession(session, deleteHref, {
    method: "POST",
    headers: { "X-Requested-With": "XMLHttpRequest" }
  });
  if (/Faça login|Nome de Usuário|login-form/i.test(html)) throw new Error("Sessao CDN nao autenticada ao excluir entrada");
  return { ok: true };
}

export async function deleteCdnStreamById(streamId: string) {
  const id = String(streamId || "").trim();
  if (!/^\d+$/.test(id)) throw new Error("ID da entrada CDN invalido");
  return deleteCdnStream(`/origin/channel/delete-stream?id=${encodeURIComponent(id)}`);
}

export async function previewCdnStreamDuplicates(channelExternalId: string) {
  const streams = await fetchCdnChannelStreams(channelExternalId);
  const candidates = findDuplicateStreams(streams);
  return {
    channelExternalId,
    total: streams.length,
    removable: candidates.filter((stream) => !stream.keep && stream.deleteHref).length,
    streams: candidates
  };
}

export async function cleanupCdnStreamDuplicates(channelExternalId: string, streamIds: string[]) {
  const preview = await previewCdnStreamDuplicates(channelExternalId);
  const allowed = new Map(preview.streams.filter((stream) => !stream.keep && stream.deleteHref).map((stream) => [stream.id, stream]));
  const results: Array<{ id: string; status: string; error?: string }> = [];
  for (const id of streamIds) {
    const stream = allowed.get(id);
    if (!stream?.deleteHref) {
      results.push({ id, status: "skipped", error: "Entrada nao esta marcada como duplicada removivel" });
      continue;
    }
    try {
      await deleteCdnStream(stream.deleteHref);
      results.push({ id, status: "deleted" });
    } catch (error) {
      results.push({ id, status: "failed", error: error instanceof Error ? error.message : "erro desconhecido" });
    }
  }
  return { results, before: preview };
}

export async function cleanupCdnStreamsById(streamIds: string[]) {
  const uniqueIds = [...new Set(streamIds.map((id) => String(id || "").trim()).filter(Boolean))];
  const results: Array<{ id: string; status: string; error?: string }> = [];
  for (const id of uniqueIds) {
    try {
      await deleteCdnStreamById(id);
      results.push({ id, status: "deleted" });
    } catch (error) {
      results.push({ id, status: "failed", error: error instanceof Error ? error.message : "erro desconhecido" });
    }
  }
  return { results };
}

export function findDuplicateStreams(streams: CdnStream[]): DuplicateStreamCandidate[] {
  const firstByGroup = new Map<string, string>();
  const firstByUri = new Map<string, string>();
  return streams.map((stream) => {
    const groupKey = String(stream.group || "").trim() || "-";
    const uriKey = normalizeStreamUri(stream.uri);
    const reasons: string[] = [];
    if (firstByGroup.has(groupKey)) reasons.push(`grupo ${groupKey} repetido`);
    else firstByGroup.set(groupKey, stream.id);
    if (uriKey && firstByUri.has(uriKey)) reasons.push("URL repetida");
    else if (uriKey) firstByUri.set(uriKey, stream.id);
    return {
      ...stream,
      duplicateReason: reasons.join(" + "),
      keep: reasons.length === 0
    };
  });
}

function normalizeStreamUri(uri: string) {
  return String(uri || "").trim().replace(/\/+$/, "").toLowerCase();
}

export function parseCdnStreams(html: string): CdnStream[] {
  const section = html.match(/Grupos de Entrada[\s\S]*?(?:<\/table>|<\/div>\s*<\/div>)/i)?.[0] || html;
  const rows = [...section.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((match) => match[1]);
  const streams: CdnStream[] = [];
  for (const row of rows) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => match[1]);
    if (cells.length < 5) continue;
    const id = text(cells[0]);
    const group = text(cells[1]);
    const typeLabel = text(cells[2]);
    const uri = text(cells[4]);
    if (!/^\d+$/.test(id) || !uri) continue;
    streams.push({
      id,
      group,
      typeLabel,
      enabled: /Desligar|Habilitado|Enabled/i.test(cells[3]),
      uri,
      multicast: text(cells[5] || ""),
      pids: text(cells[6] || ""),
      video: text(cells[7] || ""),
      audio: text(cells[8] || ""),
      updateHref: href(row, /update-stream/i),
      deleteHref: href(row, /delete-stream/i)
    });
  }
  return streams;
}

async function fetchHiddenCdnStreamsWithSession(session: CdnSession, channelExternalId: string) {
  const metricsResponse = await fetchCdnPathWithSession(session, "/origin/channel/metrics", {
    headers: { "X-Requested-With": "XMLHttpRequest", Accept: "application/json,text/plain,*/*" },
    okStatuses: [404, 500]
  });
  if (!metricsResponse.html.trim().startsWith("{")) return [];
  const payload = JSON.parse(metricsResponse.html) as { channels?: Array<Record<string, unknown>> };
  const channel = (payload.channels || []).find((item) => String(item.id || "") === String(channelExternalId));
  const pipes = channel?.pipes;
  if (!pipes || typeof pipes !== "object") return [];

  const ids = new Set<string>();
  for (const pipe of Object.values(pipes as Record<string, { vin?: { id?: unknown }; ain?: { id?: unknown } }>)) {
    const vin = String(pipe?.vin?.id || "");
    const ain = String(pipe?.ain?.id || "");
    if (/^\d+$/.test(vin)) ids.add(vin);
    if (/^\d+$/.test(ain)) ids.add(ain);
  }

  const streams: CdnStream[] = [];
  for (const id of ids) {
    const page = await fetchCdnPathWithSession(session, `/origin/channel/update-stream?id=${encodeURIComponent(id)}&ch_id=${encodeURIComponent(channelExternalId)}`, {
      okStatuses: [404]
    });
    if (page.status === 404) continue;
    const stream = parseUpdateStreamForm(id, page.html);
    if (stream) streams.push(stream);
  }
  return streams;
}

function parseUpdateStreamForm(id: string, html: string): CdnStream | null {
  const form = html.match(/<form\b[\s\S]*?<\/form>/i)?.[0] || html;
  const uri = inputValue(form, "Stream[uri]");
  const group = inputValue(form, "Stream[group]");
  const type = selectedValue(form, "Stream[type]") || "";
  if (!uri || !group) return null;
  const video = selectedValue(form, "Stream[vslot][]") || "";
  const audio = selectedValue(form, "Stream[aslot][]") || "";
  return {
    id,
    group,
    typeLabel: streamTypeLabel(type),
    enabled: true,
    uri,
    multicast: inputValue(form, "Stream[miface]") || "",
    pids: [inputValue(form, "Stream[pid]") || "0", inputValue(form, "Stream[vpid]") || "0", inputValue(form, "Stream[apid]") || "0"].join(","),
    video,
    audio,
    updateHref: `/origin/channel/update-stream?id=${encodeURIComponent(id)}`,
    deleteHref: `/origin/channel/delete-stream?id=${encodeURIComponent(id)}`
  };
}

function mergeStreams(visible: CdnStream[], hidden: CdnStream[]) {
  const byId = new Map<string, CdnStream>();
  for (const stream of [...visible, ...hidden]) byId.set(stream.id, stream);
  return [...byId.values()];
}

function formParams(html: string) {
  const params = new URLSearchParams();
  for (const input of html.match(/<input\b[^>]*>/gi) || []) {
    const name = attr(input, "name");
    if (name) params.set(name, attr(input, "value") || "");
  }
  for (const select of html.match(/<select\b[\s\S]*?<\/select>/gi) || []) {
    const name = attr(select, "name");
    if (!name || params.has(name)) continue;
    const selected = select.match(/<option\b[^>]*selected[^>]*value=["']([^"']*)["']/i)?.[1]
      || select.match(/<option\b[^>]*value=["']([^"']*)["']/i)?.[1]
      || "";
    params.set(name, selected);
  }
  return params;
}

function inputValue(html: string, name: string) {
  for (const input of html.match(/<input\b[^>]*>/gi) || []) {
    if (attr(input, "name") === name) return attr(input, "value") || "";
  }
  return "";
}

function selectedValue(html: string, name: string) {
  for (const select of html.match(/<select\b[\s\S]*?<\/select>/gi) || []) {
    if (attr(select, "name") !== name) continue;
    const options = select.match(/<option\b[^>]*>/gi) || [];
    return attr(options.find((option) => /\bselected\b/i.test(option)) || options[0] || "", "value");
  }
  return "";
}

function href(html: string, pattern: RegExp) {
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi)) {
    if (pattern.test(match[1])) return match[1].replace(/&amp;/g, "&");
  }
  return undefined;
}

function attr(html: string, name: string) {
  const match = html.match(new RegExp(`${name}=["']([^"']*)["']`, "i"));
  return match?.[1] || null;
}

function text(html: string) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#47;/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}
