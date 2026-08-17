import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { env } from "../env.js";
import { query } from "../db/pool.js";
import { createCdnSessionFromConfig, fetchCdnPathWithSession, type CdnSession } from "./cdn-client.service.js";
import { getSettings } from "./settings.service.js";
import { createCdnStreamWithSession, inferStreamType, parseCdnStreams, streamTypeLabel, type CdnStream } from "./cdn-streams.service.js";
import { CdntvWebProvider } from "./cdntv-web-provider.service.js";
import type { CdnProviderChannel, CdnProviderCredentials } from "./cdn-provider.interface.js";

type NormalizerStatus = "pending" | "running" | "completed" | "failed";
type NormalizerMode = "dry-run" | "apply" | "rollback";

type NormalizedStream = CdnStream & {
  source: "visible" | "active-form";
  priority: "rtmp" | "hplay" | "hubby" | "other";
};

type ChannelPlan = {
  channel: Pick<CdnProviderChannel, "externalId" | "number" | "name" | "normalizedStatus" | "bitrateKbps">;
  streams: NormalizedStream[];
  keep: NormalizedStream | null;
  remove: NormalizedStream[];
  move: Array<{ stream: NormalizedStream; targetGroup: string }>;
  reasons: string[];
  duplicateGroups: string[];
  hasRtmp: boolean;
  hasHplayOrHubby: boolean;
  action: "none" | "normalize";
};

type NormalizerReport = {
  targetHost: string;
  baseUrl: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt?: string;
  scannedChannels: number;
  affectedChannels: number;
  duplicateGroupChannels: number;
  multiUrlChannels: number;
  rtmpMixedChannels: number;
  plannedRemovals: number;
  plannedMoves: number;
  channels: ChannelPlan[];
  errors: Array<{ channelExternalId?: string; channelName?: string; error: string }>;
  backupFile?: string;
  apply?: {
    deleted: number;
    failed: number;
    results: Array<{ channelExternalId: string; streamId: string; status: "deleted" | "failed" | "skipped"; error?: string }>;
    moveResults: Array<{ channelExternalId: string; streamId: string; fromGroup: string; toGroup: string; status: "moved" | "failed" | "skipped"; error?: string }>;
  };
  rollback?: {
    restored: number;
    failed: number;
    results: Array<{ channelExternalId: string; streamId: string; status: "restored" | "failed" | "skipped"; error?: string }>;
    moveResults: Array<{ channelExternalId: string; streamId: string; fromGroup: string; toGroup: string; status: "restored" | "failed" | "skipped"; error?: string }>;
  };
};

type NormalizerJob = {
  id: string;
  mode: NormalizerMode;
  status: NormalizerStatus;
  progress: number;
  message: string;
  createdAt: string;
  updatedAt: string;
  report?: NormalizerReport;
  error?: string;
  sourceJobId?: string;
};

const TARGET_HOST = "45.184.114.99";
const jobs = new Map<string, NormalizerJob>();
const backupsDir = path.resolve(process.cwd(), "backups");

export function startCdnStreamNormalizerDryRun(input: { userId?: string | null; ip?: string | null }) {
  const job = createJob("dry-run");
  void runJob(job.id, async (update) => {
    const report = await buildNormalizerReport({ dryRun: true, update });
    await audit(input, "cdn.stream_normalizer.dry_run", {
      jobId: job.id,
      scanned: report.scannedChannels,
      affected: report.affectedChannels,
      plannedRemovals: report.plannedRemovals,
      plannedMoves: report.plannedMoves
    });
    return report;
  });
  return job;
}

export function startCdnStreamNormalizerApply(input: { sourceJobId: string; userId?: string | null; ip?: string | null }) {
  const source = jobs.get(input.sourceJobId);
  if (!source?.report || source.status !== "completed") throw new Error("Execute e conclua o dry-run antes de aplicar");
  const job = createJob("apply", input.sourceJobId);
  void runJob(job.id, async (update) => {
    const report = await applyNormalizerReport(source.report!, update);
    await audit(input, "cdn.stream_normalizer.applied", {
      jobId: job.id,
      sourceJobId: input.sourceJobId,
      deleted: report.apply?.deleted || 0,
      moved: report.apply?.moveResults.filter((item) => item.status === "moved").length || 0,
      failed: report.apply?.failed || 0,
      backupFile: report.backupFile
    });
    return report;
  });
  return job;
}

export function startCdnStreamNormalizerRollback(input: { sourceJobId: string; userId?: string | null; ip?: string | null }) {
  const source = jobs.get(input.sourceJobId);
  if (!source?.report?.backupFile || source.status !== "completed") throw new Error("Backup de aplicação não encontrado para rollback");
  const job = createJob("rollback", input.sourceJobId);
  void runJob(job.id, async (update) => {
    const report = await rollbackNormalizerReport(source.report!, update);
    await audit(input, "cdn.stream_normalizer.rollback", {
      jobId: job.id,
      sourceJobId: input.sourceJobId,
      restored: report.rollback?.restored || 0,
      failed: report.rollback?.failed || 0
    });
    return report;
  });
  return job;
}

export function getCdnStreamNormalizerJob(id: string) {
  return jobs.get(id) || null;
}

export function listCdnStreamNormalizerJobs() {
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
}

async function buildNormalizerReport(input: { dryRun: boolean; update: (progress: number, message: string) => void }): Promise<NormalizerReport> {
  const credentials = await currentCdnCredentials();
  assertTargetCdn(credentials.baseUrl);
  const provider = new CdntvWebProvider(credentials);
  await provider.login();
  const session = sessionFromProvider(provider);
  const startedAt = new Date().toISOString();
  input.update(4, "Sessão CDN autenticada. Lendo canais da organização configurada...");
  const channels = await provider.listChannels();
  const metrics = await fetchMetrics(session);
  const activeStreamIds = activeInputIdsByChannel(metrics);
  const report: NormalizerReport = {
    targetHost: TARGET_HOST,
    baseUrl: credentials.baseUrl,
    dryRun: input.dryRun,
    startedAt,
    scannedChannels: 0,
    affectedChannels: 0,
    duplicateGroupChannels: 0,
    multiUrlChannels: 0,
    rtmpMixedChannels: 0,
    plannedRemovals: 0,
    plannedMoves: 0,
    channels: [],
    errors: []
  };

  for (let index = 0; index < channels.length; index += 1) {
    const channel = channels[index];
    const progress = 6 + Math.round((index / Math.max(channels.length, 1)) * 88);
    input.update(progress, `Auditando ${index + 1}/${channels.length}: ${channel.name}`);
    try {
      const streams = await listChannelStreams(session, channel.externalId, activeStreamIds.get(channel.externalId) || new Set());
      const plan = planChannelNormalization(channel, streams);
      report.scannedChannels += 1;
      if (plan.action === "normalize") report.channels.push(plan);
      if (plan.duplicateGroups.length) report.duplicateGroupChannels += 1;
      if (streams.length > 1) report.multiUrlChannels += 1;
      if (plan.hasRtmp && plan.hasHplayOrHubby) report.rtmpMixedChannels += 1;
      if (index % 20 === 0) await sleep(250);
    } catch (error) {
      report.errors.push({
        channelExternalId: channel.externalId,
        channelName: channel.name,
        error: error instanceof Error ? error.message : "erro desconhecido"
      });
    }
  }
  report.affectedChannels = report.channels.length;
  report.plannedRemovals = report.channels.reduce((sum, item) => sum + item.remove.length, 0);
  report.plannedMoves = report.channels.reduce((sum, item) => sum + item.move.length, 0);
  report.finishedAt = new Date().toISOString();
  input.update(100, `Dry-run concluído: ${report.affectedChannels} canais afetados, ${report.plannedRemovals} entradas para remover, ${report.plannedMoves} grupos para mover.`);
  await persistReport("dry-run", report);
  return report;
}

async function applyNormalizerReport(dryRun: NormalizerReport, update: (progress: number, message: string) => void): Promise<NormalizerReport> {
  const credentials = await currentCdnCredentials();
  assertTargetCdn(credentials.baseUrl);
  const session = await createCdnSessionFromConfig(credentials);
  const report: NormalizerReport = JSON.parse(JSON.stringify(dryRun));
  report.dryRun = false;
  report.startedAt = new Date().toISOString();
  report.finishedAt = undefined;
  const apply = {
    deleted: 0,
    failed: 0,
    results: [] as Array<{ channelExternalId: string; streamId: string; status: "deleted" | "failed" | "skipped"; error?: string }>,
    moveResults: [] as Array<{ channelExternalId: string; streamId: string; fromGroup: string; toGroup: string; status: "moved" | "failed" | "skipped"; error?: string }>
  };
  report.apply = apply;
  report.backupFile = await persistReport("backup-before-apply", dryRun);

  const removals = report.channels.flatMap((channel) => channel.remove.map((stream) => ({ channel, stream })));
  const moves = report.channels.flatMap((channel) => channel.move.map((move) => ({ channel, move })));
  const totalOps = removals.length + moves.length;
  let opIndex = 0;
  for (const { channel, stream } of removals) {
    update(Math.round((opIndex / Math.max(totalOps, 1)) * 96), `Removendo entrada ${stream.id} de ${channel.channel.name}`);
    try {
      await deleteCdnStreamForChannel(session, channel.channel.externalId, stream.id);
      apply.results.push({ channelExternalId: channel.channel.externalId, streamId: stream.id, status: "deleted" });
      apply.deleted += 1;
    } catch (error) {
      apply.results.push({ channelExternalId: channel.channel.externalId, streamId: stream.id, status: "failed", error: error instanceof Error ? error.message : "erro desconhecido" });
      apply.failed += 1;
    }
    opIndex += 1;
    if (opIndex % 10 === 0) await sleep(300);
  }
  for (const { channel, move } of moves) {
    update(Math.round((opIndex / Math.max(totalOps, 1)) * 96), `Movendo entrada ${move.stream.id} de ${channel.channel.name} para group ${move.targetGroup}`);
    try {
      await updateCdnStreamGroup(session, channel.channel.externalId, move.stream.id, move.targetGroup);
      apply.moveResults.push({ channelExternalId: channel.channel.externalId, streamId: move.stream.id, fromGroup: move.stream.group, toGroup: move.targetGroup, status: "moved" });
    } catch (error) {
      apply.moveResults.push({ channelExternalId: channel.channel.externalId, streamId: move.stream.id, fromGroup: move.stream.group, toGroup: move.targetGroup, status: "failed", error: error instanceof Error ? error.message : "erro desconhecido" });
      apply.failed += 1;
    }
    opIndex += 1;
    if (opIndex % 10 === 0) await sleep(300);
  }
  report.finishedAt = new Date().toISOString();
  await persistReport("apply", report);
  update(100, `Aplicação concluída: ${apply.deleted} entradas removidas, ${apply.moveResults.filter((item) => item.status === "moved").length} grupos movidos, ${apply.failed} falhas.`);
  return report;
}

async function rollbackNormalizerReport(applyReport: NormalizerReport, update: (progress: number, message: string) => void): Promise<NormalizerReport> {
  const credentials = await currentCdnCredentials();
  assertTargetCdn(credentials.baseUrl);
  const session = await createCdnSessionFromConfig(credentials);
  const backupText = await fs.readFile(applyReport.backupFile!, "utf8");
  const backup = JSON.parse(backupText) as NormalizerReport;
  const removals = backup.channels.flatMap((channel) => channel.remove.map((stream) => ({ channel, stream })));
  const report: NormalizerReport = JSON.parse(JSON.stringify(backup));
  const rollback = {
    restored: 0,
    failed: 0,
    results: [] as Array<{ channelExternalId: string; streamId: string; status: "restored" | "failed" | "skipped"; error?: string }>,
    moveResults: [] as Array<{ channelExternalId: string; streamId: string; fromGroup: string; toGroup: string; status: "restored" | "failed" | "skipped"; error?: string }>
  };
  report.rollback = rollback;
  report.startedAt = new Date().toISOString();
  report.finishedAt = undefined;

  for (let index = 0; index < removals.length; index += 1) {
    const { channel, stream } = removals[index];
    update(Math.round((index / Math.max(removals.length, 1)) * 96), `Restaurando entrada ${stream.id} em ${channel.channel.name}`);
    try {
      const current = await listChannelStreams(session, channel.channel.externalId, new Set());
      if (current.some((item) => normalizeStreamUri(item.uri) === normalizeStreamUri(stream.uri) && item.group === stream.group)) {
        rollback.results.push({ channelExternalId: channel.channel.externalId, streamId: stream.id, status: "skipped", error: "Entrada já existe" });
        continue;
      }
      await createCdnStreamWithSession(session, channel.channel.externalId, {
        uri: stream.uri,
        type: inferStreamType(stream.uri),
        group: stream.group
      });
      rollback.results.push({ channelExternalId: channel.channel.externalId, streamId: stream.id, status: "restored" });
      rollback.restored += 1;
    } catch (error) {
      rollback.results.push({ channelExternalId: channel.channel.externalId, streamId: stream.id, status: "failed", error: error instanceof Error ? error.message : "erro desconhecido" });
      rollback.failed += 1;
    }
    if (index % 10 === 0) await sleep(300);
  }
  const moves = backup.channels.flatMap((channel) => channel.move.map((move) => ({ channel, move })));
  for (const { channel, move } of moves) {
    try {
      await updateCdnStreamGroup(session, channel.channel.externalId, move.stream.id, move.stream.group);
      rollback.moveResults.push({ channelExternalId: channel.channel.externalId, streamId: move.stream.id, fromGroup: move.targetGroup, toGroup: move.stream.group, status: "restored" });
    } catch (error) {
      rollback.moveResults.push({ channelExternalId: channel.channel.externalId, streamId: move.stream.id, fromGroup: move.targetGroup, toGroup: move.stream.group, status: "failed", error: error instanceof Error ? error.message : "erro desconhecido" });
      rollback.failed += 1;
    }
  }
  report.finishedAt = new Date().toISOString();
  await persistReport("rollback", report);
  update(100, `Rollback concluído: ${rollback.restored} entradas restauradas, ${rollback.failed} falhas.`);
  return report;
}

function planChannelNormalization(channel: CdnProviderChannel, streams: NormalizedStream[]): ChannelPlan {
  const sorted = [...streams].sort(streamSort);
  const rtmp = sorted.filter((stream) => stream.priority === "rtmp");
  const preferred = sorted.filter((stream) => stream.priority === "hplay" || stream.priority === "hubby");
  const byGroup = groupBy(sorted, (stream) => String(stream.group || "").trim() || "-");
  const duplicateGroups = [...byGroup.entries()].filter(([, items]) => items.length > 1).map(([group]) => group);
  const reasons: string[] = [];
  let keep: NormalizedStream | null = null;
  let remove: NormalizedStream[] = [];
  let move: Array<{ stream: NormalizedStream; targetGroup: string }> = [];

  if (rtmp.length) {
    keep = rtmp[0];
    if (preferred.length) reasons.push("RTMP presente: remover hplay.tv/hubby.cx do mesmo canal");
    remove = sorted.filter((stream) => stream.priority !== "rtmp" && /^\d+$/.test(stream.id));
    move = planGroupMoves(sorted, remove);
  } else if (preferred.length) {
    keep = preferred[0];
    if (preferred.length > 1 || sorted.length > 1) reasons.push("Sem RTMP: manter apenas uma URL hplay.tv/hubby.cx principal");
    remove = sorted.filter((stream) => stream.id !== keep!.id && /^\d+$/.test(stream.id));
  } else if (duplicateGroups.length) {
    keep = sorted[0] || null;
    reasons.push("Grupo/posição duplicada sem URL prioritária; mover duplicados para grupos livres");
    move = planGroupMoves(sorted, []);
  }

  if (duplicateGroups.length) reasons.push(`Grupos duplicados: ${duplicateGroups.join(", ")}`);
  return {
    channel: {
      externalId: channel.externalId,
      number: channel.number,
      name: channel.name,
      normalizedStatus: channel.normalizedStatus,
      bitrateKbps: channel.bitrateKbps
    },
    streams: sorted,
    keep,
    remove,
    move,
    reasons: [...new Set(reasons)],
    duplicateGroups,
    hasRtmp: Boolean(rtmp.length),
    hasHplayOrHubby: Boolean(preferred.length),
    action: remove.length || move.length ? "normalize" : "none"
  };
}

function planGroupMoves(streams: NormalizedStream[], removed: NormalizedStream[]) {
  const removedIds = new Set(removed.map((stream) => stream.id));
  const kept = streams.filter((stream) => !removedIds.has(stream.id));
  const byGroup = groupBy(kept, (stream) => String(stream.group || "").trim() || "-");
  const used = new Set(kept.map((stream) => Number(stream.group)).filter((value) => Number.isFinite(value) && value >= 0));
  const moves: Array<{ stream: NormalizedStream; targetGroup: string }> = [];
  for (const items of byGroup.values()) {
    if (items.length < 2) continue;
    const sortedItems = [...items].sort(streamSort);
    for (const stream of sortedItems.slice(1)) {
      if (!/^\d+$/.test(stream.id)) continue;
      const next = nextFreeGroup(used);
      used.add(next);
      moves.push({ stream, targetGroup: String(next) });
    }
  }
  return moves;
}

function nextFreeGroup(used: Set<number>) {
  for (let candidate = 0; candidate < 999; candidate += 1) {
    if (!used.has(candidate)) return candidate;
  }
  throw new Error("Nao ha grupo livre para mover entrada duplicada");
}

async function listChannelStreams(session: CdnSession, channelExternalId: string, activeIds: Set<string>) {
  const visiblePage = await fetchCdnPathWithSession(session, `/origin/channel/view?id=${encodeURIComponent(channelExternalId)}`);
  const visible = parseCdnStreams(visiblePage.html).map((stream) => normalizeStream(stream, "visible"));
  const active: NormalizedStream[] = [];
  for (const id of activeIds) {
    const page = await fetchCdnPathWithSession(session, `/origin/channel/update-stream?id=${encodeURIComponent(id)}&ch_id=${encodeURIComponent(channelExternalId)}`, {
      okStatuses: [404]
    });
    if (page.status === 404) continue;
    const stream = parseUpdateStreamForm(id, page.html);
    if (stream) active.push(normalizeStream(stream, "active-form"));
  }
  const byId = new Map<string, NormalizedStream>();
  for (const stream of [...visible, ...active]) byId.set(stream.id, stream);
  return [...byId.values()];
}

async function fetchMetrics(session: CdnSession) {
  const response = await fetchCdnPathWithSession(session, "/origin/channel/metrics", {
    headers: { "X-Requested-With": "XMLHttpRequest", Accept: "application/json,text/plain,*/*" },
    okStatuses: [404, 500]
  });
  if (!response.html.trim().startsWith("{")) return { channels: [] };
  return JSON.parse(response.html) as { channels?: Array<Record<string, unknown>> };
}

function activeInputIdsByChannel(metrics: { channels?: Array<Record<string, unknown>> }) {
  const result = new Map<string, Set<string>>();
  for (const channel of metrics.channels || []) {
    const channelId = String(channel.id || "");
    if (!/^\d+$/.test(channelId)) continue;
    const pipes = channel.pipes;
    if (!pipes || typeof pipes !== "object") continue;
    const ids = new Set<string>();
    for (const pipe of Object.values(pipes as Record<string, { vin?: { id?: unknown }; ain?: { id?: unknown } }>)) {
      const vin = String(pipe?.vin?.id || "");
      const ain = String(pipe?.ain?.id || "");
      if (/^\d+$/.test(vin)) ids.add(vin);
      if (/^\d+$/.test(ain)) ids.add(ain);
    }
    result.set(channelId, ids);
  }
  return result;
}

async function deleteCdnStreamForChannel(session: CdnSession, channelExternalId: string, streamId: string) {
  if (!/^\d+$/.test(channelExternalId) || !/^\d+$/.test(streamId)) throw new Error("ID de canal/entrada inválido");
  const response = await fetchCdnPathWithSession(session, `/origin/channel/delete-stream?id=${encodeURIComponent(streamId)}&ch_id=${encodeURIComponent(channelExternalId)}`, {
    method: "POST",
    headers: { "X-Requested-With": "XMLHttpRequest" },
    okStatuses: [200, 302, 303]
  });
  const body = response.html.trim();
  if (body && body !== "1" && /has-error|error-summary|inválid|invalid|erro|error/i.test(body)) {
    throw new Error(`CDN rejeitou exclusão da entrada ${streamId}: ${body.slice(0, 120)}`);
  }
}

async function updateCdnStreamGroup(session: CdnSession, channelExternalId: string, streamId: string, group: string) {
  if (!/^\d+$/.test(channelExternalId) || !/^\d+$/.test(streamId) || !/^\d+$/.test(group)) throw new Error("ID de canal/entrada/grupo inválido");
  const path = `/origin/channel/update-stream?id=${encodeURIComponent(streamId)}&ch_id=${encodeURIComponent(channelExternalId)}`;
  const page = await fetchCdnPathWithSession(session, path);
  const params = formParams(page.html);
  const oldGroup = params.get("Stream[group]") || "";
  params.set("Stream[group]", group);
  if (!params.get("Stream[uri]")) throw new Error(`Formulario da entrada ${streamId} nao contem URI`);
  const response = await fetchCdnPathWithSession(session, path, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest"
    },
    body: params,
    okStatuses: [200, 302, 303]
  });
  if (/has-error|error-summary|não pode|nao pode|inválid|invalid|required/i.test(response.html)) {
    throw new Error(`CDN rejeitou troca de group ${oldGroup} -> ${group} na entrada ${streamId}`);
  }
}

function parseUpdateStreamForm(id: string, html: string): CdnStream | null {
  const form = html.match(/<form\b[\s\S]*?<\/form>/i)?.[0] || html;
  const uri = inputValue(form, "Stream[uri]");
  const group = inputValue(form, "Stream[group]");
  const type = selectedValue(form, "Stream[type]") || inferStreamType(uri);
  if (!uri || !group) return null;
  return {
    id,
    group,
    typeLabel: streamTypeLabel(type),
    enabled: true,
    uri,
    multicast: inputValue(form, "Stream[miface]") || "",
    pids: [inputValue(form, "Stream[pid]") || "0", inputValue(form, "Stream[vpid]") || "0", inputValue(form, "Stream[apid]") || "0"].join(","),
    video: selectedValue(form, "Stream[vslot][]") || "",
    audio: selectedValue(form, "Stream[aslot][]") || "",
    updateHref: `/origin/channel/update-stream?id=${encodeURIComponent(id)}`,
    deleteHref: `/origin/channel/delete-stream?id=${encodeURIComponent(id)}`
  };
}

function formParams(html: string) {
  const form = html.match(/<form\b[\s\S]*?<\/form>/i)?.[0] || html;
  const params = new URLSearchParams();
  for (const input of form.match(/<input\b[^>]*>/gi) || []) {
    const name = attr(input, "name");
    const type = (attr(input, "type") || "text").toLowerCase();
    if (!name || type === "file") continue;
    if ((type === "checkbox" || type === "radio") && !/\bchecked\b/i.test(input)) continue;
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

function normalizeStream(stream: CdnStream, source: NormalizedStream["source"]): NormalizedStream {
  return { ...stream, source, priority: streamPriority(stream) };
}

function streamPriority(stream: CdnStream): NormalizedStream["priority"] {
  const uri = normalizeStreamUri(stream.uri);
  const type = normalizeName(stream.typeLabel);
  if (/^rtmp:\/\//.test(uri) || type.includes("rtmp")) return "rtmp";
  if (uri.includes("hplay.tv")) return "hplay";
  if (uri.includes("hubby.cx")) return "hubby";
  return "other";
}

function streamSort(a: NormalizedStream, b: NormalizedStream) {
  const rank = { rtmp: 0, hplay: 1, hubby: 2, other: 3 };
  if (rank[a.priority] !== rank[b.priority]) return rank[a.priority] - rank[b.priority];
  if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
  const qualityDelta = qualityScore(b) - qualityScore(a);
  if (qualityDelta) return qualityDelta;
  return Number(a.group || 9999) - Number(b.group || 9999) || Number(a.id) - Number(b.id);
}

function qualityScore(stream: NormalizedStream) {
  const values = [stream.video, stream.audio, stream.uri, stream.typeLabel].join(" ").toLowerCase();
  if (/2160p|4k/.test(values)) return 2160;
  if (/1080p|fhd/.test(values)) return 1080;
  if (/720p|hd/.test(values)) return 720;
  if (/480p/.test(values)) return 480;
  if (/360p/.test(values)) return 360;
  return 0;
}

async function currentCdnCredentials(): Promise<CdnProviderCredentials> {
  const settings = await getSettings();
  return {
    baseUrl: settings["cdn.baseUrl"] || env.CDN_BASE_URL,
    username: settings["cdn.username"] || env.CDN_USERNAME || "",
    password: settings["cdn.password"] || env.CDN_PASSWORD || "",
    originHost: settings["cdn.originHost"] || env.CDN_ORIGIN_HOST,
    organizationName: settings["cdn.organizationName"] || "Main Org.",
    timeoutMs: env.COLLECT_TIMEOUT_MS
  };
}

function assertTargetCdn(baseUrl: string) {
  const host = new URL(baseUrl).hostname;
  if (host !== TARGET_HOST) throw new Error(`Normalizador bloqueado: CDN atual é ${host}, alvo permitido é ${TARGET_HOST}`);
}

function sessionFromProvider(provider: CdntvWebProvider) {
  const session = (provider as unknown as { session?: CdnSession | null }).session;
  if (!session) throw new Error("Sessão CDN não inicializada");
  return session;
}

function createJob(mode: NormalizerMode, sourceJobId?: string): NormalizerJob {
  const now = new Date().toISOString();
  const job: NormalizerJob = {
    id: crypto.randomUUID(),
    mode,
    status: "pending",
    progress: 0,
    message: "Aguardando execução",
    createdAt: now,
    updatedAt: now,
    sourceJobId
  };
  jobs.set(job.id, job);
  return job;
}

async function runJob(id: string, fn: (update: (progress: number, message: string) => void) => Promise<NormalizerReport>) {
  const job = jobs.get(id);
  if (!job) return;
  const update = (progress: number, message: string) => {
    job.status = "running";
    job.progress = Math.max(0, Math.min(100, progress));
    job.message = message;
    job.updatedAt = new Date().toISOString();
  };
  try {
    update(1, "Iniciando rotina de normalização");
    job.report = await fn(update);
    job.status = "completed";
    job.progress = 100;
    job.updatedAt = new Date().toISOString();
  } catch (error) {
    job.status = "failed";
    job.error = error instanceof Error ? error.message : "erro desconhecido";
    job.message = job.error;
    job.updatedAt = new Date().toISOString();
  }
}

async function persistReport(prefix: string, report: NormalizerReport) {
  await fs.mkdir(backupsDir, { recursive: true });
  const filename = `cdn-stream-normalizer-${prefix}-${Date.now()}.json`;
  const file = path.join(backupsDir, filename);
  await fs.writeFile(file, JSON.stringify(report, null, 2), "utf8");
  return file;
}

async function audit(input: { userId?: string | null; ip?: string | null }, action: string, metadata: Record<string, unknown>) {
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
    input.userId || null,
    action,
    JSON.stringify(metadata),
    input.ip || null
  ]).catch(() => undefined);
}

function groupBy<T>(items: T[], keyFn: (item: T) => string) {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    map.set(key, [...(map.get(key) || []), item]);
  }
  return map;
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

function attr(html: string, name: string) {
  return html.match(new RegExp(`${name}=["']([^"']*)["']`, "i"))?.[1] || "";
}

function normalizeStreamUri(value: string) {
  return String(value || "").trim().replace(/\/+$/, "").toLowerCase();
}

function normalizeName(value: string) {
  return String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
