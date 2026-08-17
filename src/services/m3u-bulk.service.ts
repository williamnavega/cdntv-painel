import { query } from "../db/pool.js";
import { createCdnStream, deleteCdnStream, fetchCdnChannelStreams, inferStreamType, streamTypeLabel } from "./cdn-streams.service.js";
import { parseM3u, type M3uEntry } from "./m3u.service.js";

export type BulkMode = "add" | "replace";

type ChannelRow = {
  id: string;
  external_id: string | null;
  name: string;
  normalized_status: string;
  disabled: boolean;
};

type ChannelMatch = {
  channel: ChannelRow | null;
  score: number;
};

export function parseM3uAttributes(info: string) {
  const attrs: Record<string, string> = {};
  for (const match of info.matchAll(/([\w-]+)=["']([^"']*)["']/g)) attrs[match[1].toLowerCase()] = match[2];
  return attrs;
}

export function normalizeChannelKey(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/gi, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

export async function createM3uBulkJob(input: { name: string; mode: BulkMode; sourceUrl?: string; m3uText?: string; channelIds?: string[]; createdBy?: string | null }) {
  const m3uText = input.m3uText?.trim() || await fetchM3uText(input.sourceUrl || "");
  const entries = parseM3u(m3uText);
  if (!entries.length) throw new Error("M3U sem canais validos para importar");

  const channels = await loadChannels(input.channelIds);
  if (input.channelIds?.length && !channels.length) throw new Error("Nenhum canal selecionado foi encontrado no banco");
  const selectedIds = new Set(input.channelIds || []);
  const seen = new Set<string>();
  const job = await query<{ id: string }>(
    `INSERT INTO m3u_bulk_jobs(name, mode, source_url, status, total_items, created_by)
     VALUES ($1,$2,$3,'draft',$4,$5) RETURNING id`,
    [input.name, input.mode, input.sourceUrl || null, entries.length, input.createdBy || null]
  );
  const jobId = job.rows[0].id;

  const planned = entries.map((entry, index) => {
    const attrs = parseM3uAttributes(entry.info);
    const m3uName = attrs["tvg-name"] || entry.name;
    const match = matchChannel(entry, attrs, channels);
    const channel = match.channel;
    const duplicateKey = normalizeChannelKey(m3uName);
    const matchStatus = channel ? channel.disabled || channel.normalized_status === "disabled" ? "skipped_disabled" : channel.normalized_status === "offline" ? "skipped_offline" : "matched" : "not_found";
    const requestedType = normalizeStreamType(attrs["stream-type"] || attrs["type"]);
    return { index, entry, attrs, m3uName, channel, duplicateKey, matchStatus, requestedType, score: match.score };
  }).filter((item) => !selectedIds.size || item.channel);

  const bestItemByChannel = new Map<string, number>();
  for (const item of planned) {
    if (!item.channel || item.matchStatus !== "matched") continue;
    const currentIndex = bestItemByChannel.get(item.channel.id);
    const current = currentIndex === undefined ? null : planned[currentIndex];
    if (!current || item.score > current.score || (item.score === current.score && item.m3uName.length < current.m3uName.length)) {
      bestItemByChannel.set(item.channel.id, planned.indexOf(item));
    }
  }

  for (const item of planned) {
    const action = item.matchStatus === "matched"
      && item.channel
      && bestItemByChannel.get(item.channel.id) === planned.indexOf(item)
      && !seen.has(item.duplicateKey)
      ? input.mode
      : "skip";
    seen.add(item.duplicateKey);
    await query(
      `INSERT INTO m3u_bulk_items(job_id, channel_id, channel_external_id, channel_name, m3u_name, m3u_tvg_id,
        new_uri, stream_type, group_code, match_status, match_score, action, apply_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        jobId,
        item.channel?.id || null,
        item.channel?.external_id || null,
        item.channel?.name || null,
        item.m3uName,
        item.attrs["tvg-id"] || null,
        item.entry.url,
        item.requestedType || inferStreamType(item.entry.url),
        "1",
        item.matchStatus,
        item.score,
        action,
        action === "skip" ? "skipped" : "pending"
      ]
    );
  }
  await refreshJobCounters(jobId);
  return getM3uBulkJob(jobId);
}

export async function analyzeM3uUpload(m3uText: string) {
  const entries = parseM3u(m3uText);
  if (!entries.length) throw new Error("M3U sem canais validos para importar");
  const channels = await loadChannels();
  const analyzed = entries.slice(0, 1000).map((entry) => {
    const attrs = parseM3uAttributes(entry.info);
    const m3uName = attrs["tvg-name"] || entry.name;
    const match = matchChannel(entry, attrs, channels);
    return {
      name: m3uName,
      url: entry.url,
      group: entry.group || attrs["group-title"] || "",
      tvgId: attrs["tvg-id"] || "",
      streamType: normalizeStreamType(attrs["stream-type"] || attrs["type"]) || inferStreamType(entry.url),
      matched: Boolean(match.channel),
      matchScore: match.score,
      channelId: match.channel?.id || null,
      channelExternalId: match.channel?.external_id || null,
      channelName: match.channel?.name || null,
      channelStatus: match.channel?.normalized_status || null,
      disabled: Boolean(match.channel?.disabled)
    };
  });
  return {
    total: entries.length,
    analyzed: analyzed.length,
    matched: analyzed.filter((entry) => entry.matched && !entry.disabled && entry.channelStatus !== "offline" && entry.channelStatus !== "disabled").length,
    offlineOrDisabled: analyzed.filter((entry) => entry.matched && (entry.disabled || entry.channelStatus === "offline" || entry.channelStatus === "disabled")).length,
    notFound: analyzed.filter((entry) => !entry.matched).length,
    entries: analyzed
  };
}

export async function listM3uBulkJobs() {
  const rows = await query(
    `SELECT id, name, mode, source_url, status, total_items, matched_items, skipped_items, applied_items, failed_items,
      started_at, finished_at, created_at, updated_at
     FROM m3u_bulk_jobs ORDER BY created_at DESC LIMIT 30`
  );
  return rows.rows;
}

export async function getM3uBulkJob(jobId: string) {
  const job = await query("SELECT * FROM m3u_bulk_jobs WHERE id=$1", [jobId]);
  if (!job.rowCount) throw new Error("Job M3U nao encontrado");
  const items = await query(
    `SELECT *, $2::text type_label
     FROM m3u_bulk_items
     WHERE job_id=$1
     ORDER BY CASE match_status WHEN 'matched' THEN 0 WHEN 'skipped_offline' THEN 1 WHEN 'skipped_disabled' THEN 2 ELSE 3 END,
       channel_name NULLS LAST, m3u_name
     LIMIT 500`,
    [jobId, ""]
  );
  return {
    job: job.rows[0],
    items: items.rows.map((item) => ({ ...item, type_label: streamTypeLabel(item.stream_type) }))
  };
}

export async function applyM3uBulkItems(jobId: string, itemIds: string[]) {
  const selected = await query<{
    id: string;
    channel_external_id: string | null;
    channel_name: string | null;
    new_uri: string;
    stream_type: string;
    group_code: string;
    action: "add" | "replace" | "skip";
    apply_status: string;
  }>(
    `SELECT id, channel_external_id, channel_name, new_uri, stream_type, group_code, action, apply_status
     FROM m3u_bulk_items
     WHERE job_id=$1 AND id=ANY($2::uuid[]) AND match_status='matched' AND action IN ('add','replace')`,
    [jobId, itemIds]
  );
  if (!selected.rowCount) throw new Error("Nenhum item valido selecionado para aplicar");
  await query("UPDATE m3u_bulk_jobs SET status='applying', started_at=coalesce(started_at, now()), updated_at=now() WHERE id=$1", [jobId]);

  const results: Array<{ id: string; status: string; error?: string }> = [];
  const appliedChannels = new Set<string>();
  for (const item of selected.rows) {
    try {
      if (!item.channel_external_id) throw new Error("Canal sem ID externo da CDN");
      if (appliedChannels.has(item.channel_external_id)) {
        await query("UPDATE m3u_bulk_items SET apply_status='skipped', error_message=$2 WHERE id=$1", [item.id, "Ignorado: outro fluxo ja foi aplicado neste canal nesta operacao"]);
        results.push({ id: item.id, status: "skipped" });
        continue;
      }
      const alreadyHandled = await query(
        `SELECT 1 FROM m3u_bulk_items
         WHERE job_id=$1 AND channel_external_id=$2 AND id<>$3 AND apply_status IN ('applied','skipped')
         LIMIT 1`,
        [jobId, item.channel_external_id, item.id]
      );
      if (alreadyHandled.rowCount) {
        await query("UPDATE m3u_bulk_items SET apply_status='skipped', error_message=$2 WHERE id=$1", [item.id, "Ignorado: este canal ja foi tratado em lote anterior"]);
        results.push({ id: item.id, status: "skipped" });
        continue;
      }
      const oldStreams = await fetchCdnChannelStreams(item.channel_external_id);
      const group = nextAvailableGroup(oldStreams, item.group_code);
      assertGroupIsAvailable(oldStreams, group);
      await createCdnStream(item.channel_external_id, { uri: item.new_uri, type: item.stream_type, group });
      appliedChannels.add(item.channel_external_id);
      if (item.action === "replace") {
        for (const stream of oldStreams.filter((stream) => stream.deleteHref)) {
          await deleteCdnStream(stream.deleteHref as string);
        }
      }
      await query(
        "UPDATE m3u_bulk_items SET old_streams=$2, group_code=$3, apply_status='applied', error_message=NULL, applied_at=now() WHERE id=$1",
        [item.id, JSON.stringify(oldStreams), group]
      );
      results.push({ id: item.id, status: "applied" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "erro desconhecido";
      await query("UPDATE m3u_bulk_items SET apply_status='failed', error_message=$2 WHERE id=$1", [item.id, message]);
      results.push({ id: item.id, status: "failed", error: message });
    }
  }
  await refreshJobCounters(jobId);
  return { results, ...(await getM3uBulkJob(jobId)) };
}

export function nextAvailableGroup(streams: Array<{ group?: string | null }>, fallback = "1") {
  const used = new Set(
    streams
      .map((stream) => String(stream.group || "").trim())
      .filter(Boolean)
  );
  for (let group = 1; group <= 99; group += 1) {
    const value = String(group);
    if (!used.has(value)) return value;
  }
  const preferred = String(fallback || "1").trim() || "1";
  return used.has(preferred) ? String(used.size + 1) : preferred;
}

export function assertGroupIsAvailable(streams: Array<{ group?: string | null }>, group: string) {
  const target = String(group || "").trim();
  if (!target) throw new Error("Grupo de entrada invalido para aplicacao na CDN");
  const used = new Set(streams.map((stream) => String(stream.group || "").trim()).filter(Boolean));
  if (used.has(target)) {
    throw new Error(`Grupo ${target} ja esta em uso neste canal; aplicacao bloqueada para evitar duplicidade`);
  }
}

async function loadChannels(channelIds?: string[]) {
  const params: unknown[] = [];
  const where = channelIds?.length ? "WHERE c.id=ANY($1::uuid[])" : "";
  if (channelIds?.length) params.push(channelIds);
  const rows = await query<ChannelRow>(
    `SELECT c.id, c.external_id, c.name, c.normalized_status,
      EXISTS(SELECT 1 FROM disabled_channels d WHERE d.channel_id=c.id AND d.status='disabled') disabled
     FROM channels c
     ${where}`,
    params
  );
  return rows.rows;
}

export function scoreChannelName(source: string, target: string) {
  const a = canonicalChannelKey(source);
  const b = canonicalChannelKey(target);
  if (!a || !b) return 0;
  if (a === b) return 100;
  const compactA = a.replace(/\s+/g, "");
  const compactB = b.replace(/\s+/g, "");
  if (compactA === compactB) return 98;
  if (isContainedSignal(a, b)) return 92;
  const tokenScore = tokenSimilarity(a, b);
  const editScore = levenshteinSimilarity(compactA, compactB);
  return Math.round(Math.max(tokenScore, editScore));
}

function matchChannel(entry: M3uEntry, attrs: Record<string, string>, channels: ChannelRow[]): ChannelMatch {
  const rawCandidates = [attrs["tvg-name"], entry.name, attrs["tvg-id"]].filter(Boolean) as string[];
  const candidates = rawCandidates.flatMap((candidate) => channelCandidateKeys(candidate));
  const tvgId = normalizeChannelKey(attrs["tvg-id"] || "");

  let best: ChannelMatch = { channel: null, score: 0 };
  for (const channel of channels) {
    const externalId = normalizeChannelKey(channel.external_id || "");
    if (tvgId && externalId && tvgId === externalId) return { channel, score: 100 };
    for (const candidate of candidates) {
      const score = scoreChannelName(candidate, channel.name);
      if (score > best.score) best = { channel, score };
    }
  }
  return best.score >= 82 ? best : { channel: null, score: best.score };
}

function channelCandidateKeys(value: string) {
  const clean = String(value || "").trim();
  const candidates = new Set([clean]);
  const withoutPrefix = clean.replace(/^\[[^\]]+\]\s*/i, "").replace(/^\d+\s*[-_.]\s*/, "");
  candidates.add(withoutPrefix);
  const parts = withoutPrefix.split(/\s+\|\s+|\s+-\s+|:/).map((part) => part.trim()).filter(Boolean);
  for (const part of parts) candidates.add(part);
  if (parts.length > 1) candidates.add(parts.slice(-1)[0]);
  return [...candidates].filter(Boolean);
}

function canonicalChannelKey(value: string) {
  return normalizeChannelKey(value)
    .replace(/\brecordtv\b/g, "record tv")
    .replace(/\b(\d+)\s*h\b/g, "$1h")
    .replace(/\bbahia\b/g, "ba")
    .replace(/\bsao paulo\b/g, "sp")
    .replace(/\brio de janeiro\b/g, "rj")
    .replace(/\bminas gerais\b/g, "mg")
    .replace(/\brio grande do sul\b/g, "rs")
    .replace(/\bparana\b/g, "pr")
    .replace(/\bsanta catarina\b/g, "sc")
    .replace(/\bpernambuco\b/g, "pe")
    .replace(/\bceara\b/g, "ce")
    .replace(/\bgoias\b/g, "go")
    .replace(/\bespirito santo\b/g, "es")
    .replace(/\b(tv|canal|hd|fhd|uhd|4k|sd|br|brasil|ao vivo)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isContainedSignal(a: string, b: string) {
  if (a.length < 4 || b.length < 4) return false;
  const short = a.length <= b.length ? a : b;
  const long = a.length > b.length ? a : b;
  const shortTokens = short.split(" ").filter((token) => token.length > 1);
  if (shortTokens.length < 2 && short.length < 6) return false;
  return long.includes(short) || shortTokens.every((token) => long.split(" ").includes(token));
}

function tokenSimilarity(a: string, b: string) {
  const aTokens = new Set(a.split(" ").filter((token) => token.length > 1));
  const bTokens = new Set(b.split(" ").filter((token) => token.length > 1));
  if (!aTokens.size || !bTokens.size) return 0;
  const intersection = [...aTokens].filter((token) => bTokens.has(token)).length;
  const union = new Set([...aTokens, ...bTokens]).size;
  return (intersection / union) * 100;
}

function levenshteinSimilarity(a: string, b: string) {
  const max = Math.max(a.length, b.length);
  if (!max) return 0;
  const distance = levenshteinDistance(a, b);
  return ((max - distance) / max) * 100;
}

function levenshteinDistance(a: string, b: string) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return dp[a.length][b.length];
}

export function normalizeStreamType(value?: string) {
  const type = String(value || "").trim().toLowerCase();
  const aliases: Record<string, string> = {
    hls: "pulledhls",
    http: "pulledmpts",
    mpts: "pulledmpts",
    rtmp: "pulledrtmp",
    rtsp: "pulledrtsp",
    srt: "pulledsrt",
    dash: "pulleddash",
    pulledhls: "pulledhls",
    pulledmpts: "pulledmpts",
    pulledrtmp: "pulledrtmp",
    pulledrtsp: "pulledrtsp",
    pulledsrt: "pulledsrt",
    pulleddash: "pulleddash"
  };
  return aliases[type] || "";
}

async function fetchM3uText(sourceUrl: string) {
  if (!sourceUrl) throw new Error("Informe uma URL M3U ou cole o conteudo da lista");
  const response = await fetch(sourceUrl, { headers: { "User-Agent": "HubISP-CDN-Monitor/1.0", Accept: "audio/x-mpegurl,text/plain,*/*" } });
  const text = await response.text();
  if (!response.ok) throw new Error(`M3U indisponivel: HTTP ${response.status}`);
  return text;
}

async function refreshJobCounters(jobId: string) {
  await query(
    `UPDATE m3u_bulk_jobs SET
      matched_items=(SELECT count(*)::int FROM m3u_bulk_items WHERE job_id=$1 AND match_status='matched'),
      skipped_items=(SELECT count(*)::int FROM m3u_bulk_items WHERE job_id=$1 AND match_status<>'matched'),
      applied_items=(SELECT count(*)::int FROM m3u_bulk_items WHERE job_id=$1 AND apply_status='applied'),
      failed_items=(SELECT count(*)::int FROM m3u_bulk_items WHERE job_id=$1 AND apply_status='failed'),
      status=CASE
        WHEN (SELECT count(*) FROM m3u_bulk_items WHERE job_id=$1 AND apply_status='failed') > 0 THEN 'partial'
        WHEN (SELECT count(*) FROM m3u_bulk_items WHERE job_id=$1 AND apply_status='pending') = 0
          AND (SELECT count(*) FROM m3u_bulk_items WHERE job_id=$1 AND apply_status='applied') > 0 THEN 'completed'
        ELSE status
      END,
      finished_at=CASE
        WHEN (SELECT count(*) FROM m3u_bulk_items WHERE job_id=$1 AND apply_status='pending') = 0
          AND status='applying' THEN now()
        ELSE finished_at
      END,
      updated_at=now()
     WHERE id=$1`,
    [jobId]
  );
}
