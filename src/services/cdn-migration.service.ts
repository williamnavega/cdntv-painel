import { query } from "../db/pool.js";
import { env } from "../env.js";
import { decryptSecret, encryptSecret, redact } from "../utils/crypto.js";
import { getSettings } from "./settings.service.js";
import { CdntvWebProvider } from "./cdntv-web-provider.service.js";
import { createCdnSessionFromConfig, fetchCdnPathWithSession } from "./cdn-client.service.js";
import { createCdnCategoryWithSession, fetchCdnChannelCategoryCatalog, listCdnCategoriesWithSession, normalizeCategoryName, updateCdnChannelCategoriesWithSession } from "./cdn-categories.service.js";
import type { CdnProviderChannel, CdnProviderCredentials } from "./cdn-provider.interface.js";
import { createCdnStreamWithSession, deleteCdnStreamWithSession, inferStreamType, type CdnStream } from "./cdn-streams.service.js";
import { normalizeChannelKey, scoreChannelName } from "./m3u-bulk.service.js";
import { buildSmartChannelOrder, getSmartOrderSettings } from "./cdn-smart-order.service.js";

type DestinationRow = {
  id: string;
  name: string;
  base_url: string;
  username: string;
  password_encrypted: string;
  origin_host: string;
  organization_name: string;
  active: boolean;
  use_as_source: boolean;
  use_as_destination: boolean;
  notes: string | null;
  last_status: string | null;
  last_error: string | null;
  last_checked_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

type SourceChannel = {
  id: string | null;
  external_id: string;
  number: number | null;
  name: string;
  normalized_status: string;
  current_status: string;
  disabled: boolean;
  output_url?: string | null;
  logo_url?: string | null;
};

export type MigrationOptions = {
  stableOnly?: boolean;
  ignoreOffline?: boolean;
  ignoreUnstable?: boolean;
  ignoreDisabled?: boolean;
  allowCreate?: boolean;
  allowUpdate?: boolean;
  overwrite?: boolean;
  fullCompare?: boolean;
  limit?: number;
};

export function publicDestination(row: DestinationRow) {
  return {
    id: row.id,
    name: row.name,
    base_url: row.base_url,
    username: row.username,
    username_redacted: redact(row.username),
    origin_host: row.origin_host,
    organization_name: row.organization_name,
    active: row.active,
    use_as_source: row.use_as_source,
    use_as_destination: row.use_as_destination,
    notes: row.notes,
    last_status: row.last_status,
    last_error: row.last_error,
    last_checked_at: row.last_checked_at,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

export async function listCdnDestinations() {
  const rows = await query<DestinationRow>("SELECT * FROM cdn_destinations ORDER BY active DESC, name");
  return rows.rows.map(publicDestination);
}

export async function listCdnMigrationSources() {
  const external = await listCdnDestinations();
  return [
    {
      id: "current",
      name: "CDN monitorada atual",
      base_url: (await getSettings())["cdn.baseUrl"] || env.CDN_BASE_URL,
      active: true,
      current: true
    },
    ...external.filter((item) => item.active && item.use_as_source).map((item) => ({ ...item, current: false }))
  ];
}

export async function saveCdnDestination(input: {
  id?: string;
  name: string;
  baseUrl: string;
  username: string;
  password?: string;
  originHost?: string;
  organizationName?: string;
  active: boolean;
  useAsSource?: boolean;
  useAsDestination?: boolean;
  notes?: string | null;
  createdBy?: string | null;
}) {
  if (input.id) {
    const current = await getDestinationRow(input.id, false);
    const password = input.password ? encryptSecret(input.password) : current.password_encrypted;
    const row = await query<DestinationRow>(
      `UPDATE cdn_destinations SET name=$2, base_url=$3, username=$4, password_encrypted=$5, origin_host=$6,
        organization_name=$7, active=$8, notes=$9, use_as_source=$10, use_as_destination=$11, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [input.id, input.name, input.baseUrl, input.username, password, input.originHost || "127.0.0.1", input.organizationName || "Main Org.", input.active, input.notes || null, input.useAsSource !== false, input.useAsDestination !== false]
    );
    return publicDestination(row.rows[0]);
  }
  if (!input.password) throw new Error("Senha da CDN destino obrigatoria");
  const row = await query<DestinationRow>(
    `INSERT INTO cdn_destinations(name, base_url, username, password_encrypted, origin_host, organization_name, active, notes, created_by, use_as_source, use_as_destination)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [input.name, input.baseUrl, input.username, encryptSecret(input.password), input.originHost || "127.0.0.1", input.organizationName || "Main Org.", input.active, input.notes || null, input.createdBy || null, input.useAsSource !== false, input.useAsDestination !== false]
  );
  return publicDestination(row.rows[0]);
}

export async function deleteCdnDestination(id: string) {
  const used = await query("SELECT 1 FROM cdn_migration_jobs WHERE destination_id=$1 LIMIT 1", [id]);
  if (used.rowCount) throw new Error("Destino possui operacoes registradas; desative em vez de excluir para preservar auditoria");
  await query("DELETE FROM cdn_destinations WHERE id=$1", [id]);
}

export async function testCdnDestination(id: string) {
  const destination = await getDestinationCredentials(id);
  const provider = new CdntvWebProvider(destination.credentials);
  const result = await provider.testConnection();
  await query(
    "UPDATE cdn_destinations SET last_status=$2, last_error=$3, last_checked_at=now(), updated_at=now() WHERE id=$1",
    [id, result.ok ? "online" : "offline", result.ok ? null : result.error || "falha desconhecida"]
  );
  return result;
}

export async function createCdnMigrationPreview(input: { sourceId?: string | null; destinationId: string; options: MigrationOptions; createdBy?: string | null }) {
  const startedAt = Date.now();
  const options = normalizeOptions(input.options);
  if (input.sourceId && input.sourceId !== "current" && input.sourceId === input.destinationId) {
    throw new Error("CDN origem e CDN destino nao podem ser a mesma");
  }
  const source = await getMigrationSource(input.sourceId);
  const destination = await getDestinationCredentials(input.destinationId);
  const provider = new CdntvWebProvider(destination.credentials);
  const destinationChannels = await provider.listChannels();
  const sourceChannels = await loadSourceChannels(options.limit || 500, source);
  const sourceOutputs = await sourceOutputUrlsByExternalId(source, sourceChannels);
  const sourceCategories = await sourceCategoriesByExternalId(source).catch(() => new Map<string, Array<{ name: string; rating: number }>>());
  const destinationCategories = await listDestinationCategoryKeys(destination.credentials).catch(() => new Set<string>());
  const categoriesToCreate = new Set<string>();

  const job = await query<{ id: string }>(
    `INSERT INTO cdn_migration_jobs(source_id, source_name, destination_id, mode, status, options, created_by)
     VALUES ($1,$2,$3,'preview','draft',$4,$5) RETURNING id`,
    [source.id, source.name, input.destinationId, JSON.stringify(options), input.createdBy || null]
  );
  const jobId = job.rows[0].id;

  let deepComparisons = 0;
  for (const source of sourceChannels) {
    const filtered = filterReason(source, options);
    const sourceStreamUrl = sourceOutputs.get(source.external_id) || "";
    const match = bestDestinationMatch(source, destinationChannels);
    const shouldCompareDestinationStreams = Boolean(
      match.channel
      && sourceStreamUrl
      && !filtered
      && options.allowUpdate
      && canDeepComparePreview(startedAt, deepComparisons, options.fullCompare)
    );
    const destinationStreams = shouldCompareDestinationStreams
      ? await safeDestinationStreams(provider, match.channel!.externalId)
      : { streams: [] as CdnStream[], error: null as string | null };
    if (shouldCompareDestinationStreams) deepComparisons += 1;
    const destinationStreamUrl = destinationStreams.streams.map((stream) => stream.uri).filter(Boolean).join("\n");
    const streamDiff = Boolean(shouldCompareDestinationStreams && match.channel && sourceStreamUrl && !streamExists(destinationStreams.streams, sourceStreamUrl));
    const missingOutput = !sourceStreamUrl ? "Canal origem sem UID/URL de saida HLS mapeada pela CDN" : null;
    const unsupportedProtocol = sourceStreamUrl && !isHttpHttpsHlsMigrationStream(sourceStreamUrl)
      ? "Fluxo origem fora do escopo HTTP/HTTPS/HLS; RTMP/RTSP/SRT nao entram nesta migracao"
      : null;
    const sameStream = shouldCompareDestinationStreams && match.channel && sourceStreamUrl && !streamDiff;
    const compareError = match.channel && sourceStreamUrl && destinationStreams.error ? `Nao foi possivel comparar fluxos do destino: ${destinationStreams.error}` : null;
    const compareDeferred = match.channel && sourceStreamUrl && options.allowUpdate && !shouldCompareDestinationStreams && !filtered && !missingOutput
      ? "Comparacao profunda de fluxo adiada para manter a previa abaixo do limite de 60s; gere previa com limite menor para atualizar este canal"
      : null;
    const action = filtered || missingOutput || unsupportedProtocol
      ? "ignore"
      : compareError || compareDeferred
        ? "ignore"
      : match.channel
        ? sameStream ? "ignore" : options.allowUpdate ? "update" : "ignore"
        : options.allowCreate ? "create" : "ignore";
    const sourceCats = sourceCategories.get(source.external_id) || [];
    for (const category of sourceCats) {
      const key = normalizeCategoryName(category.name);
      if (key && !destinationCategories.has(key)) categoriesToCreate.add(key);
    }
    const error = filtered || missingOutput || unsupportedProtocol || compareError || compareDeferred
      || (action === "ignore" && match.channel && sameStream ? "Fluxo ja existe no destino; sem alteracao necessaria" : null)
      || (action === "ignore" && match.channel && !sameStream && !options.allowUpdate ? "Canal existe no destino, mas atualizacao de fluxo esta desativada" : null)
      || (action === "ignore" && !match.channel ? "Canal nao existe no destino e criacao esta desativada" : null);
    await query(
      `INSERT INTO cdn_migration_items(job_id, source_channel_id, source_external_id, source_name, source_status, source_group,
        source_stream_url, destination_channel_id, destination_name, destination_status, match_confidence, action, selected, apply_status, error_message,
        source_number, source_logo_url, destination_stream_url, stream_diff, technical)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        jobId,
        source.id,
        source.external_id,
        source.name,
        source.normalized_status,
        JSON.stringify(sourceCats),
        sourceStreamUrl,
        match.channel?.externalId || null,
        match.channel?.name || null,
        match.channel?.normalizedStatus || null,
        match.score,
        action,
        action !== "ignore",
        action === "ignore" ? "skipped" : "pending",
        error,
        source.number,
        source.logo_url || null,
        destinationStreamUrl || null,
        streamDiff,
        JSON.stringify({
          sourceStatus: source.current_status,
          sourceNumber: source.number,
          sourceLogoUrl: source.logo_url || null,
          destinationStreams: destinationStreams.streams.map((stream) => ({ id: stream.id, group: stream.group, typeLabel: stream.typeLabel, uri: stream.uri, enabled: stream.enabled })),
          oldStreamWillBeDeleted: action === "update" && destinationStreams.streams.some((stream) => normalizeStreamUri(stream.uri) !== normalizeStreamUri(sourceStreamUrl))
        })
      ]
    );
  }
  await query("UPDATE cdn_migration_jobs SET category_create_items=$2, updated_at=now() WHERE id=$1", [jobId, categoriesToCreate.size]);
  await refreshMigrationCounters(jobId);
  return getCdnMigrationJob(jobId);
}

function canDeepComparePreview(startedAt: number, deepComparisons: number, fullCompare = false) {
  const elapsedMs = Date.now() - startedAt;
  if (fullCompare) return elapsedMs < 600000 && deepComparisons < 1000;
  return elapsedMs < 35000 && deepComparisons < 30;
}

export async function listCdnMigrationJobs() {
  const rows = await query(
    `SELECT j.*, d.name destination_name, s.name external_source_name
     FROM cdn_migration_jobs j
     JOIN cdn_destinations d ON d.id=j.destination_id
     LEFT JOIN cdn_destinations s ON s.id=j.source_id
     ORDER BY j.created_at DESC LIMIT 30`
  );
  return rows.rows;
}

export async function getCdnMigrationJob(jobId: string) {
  const job = await query(
    `SELECT j.*, d.name destination_name, d.base_url destination_base_url, s.name external_source_name, s.base_url source_base_url
     FROM cdn_migration_jobs j
     JOIN cdn_destinations d ON d.id=j.destination_id
     LEFT JOIN cdn_destinations s ON s.id=j.source_id
     WHERE j.id=$1`,
    [jobId]
  );
  if (!job.rowCount) throw new Error("Operacao de migracao nao encontrada");
  const items = await query(
    `SELECT * FROM cdn_migration_items
     WHERE job_id=$1
     ORDER BY CASE action WHEN 'update' THEN 0 WHEN 'create' THEN 1 ELSE 2 END, match_confidence DESC, source_name
     LIMIT 800`,
    [jobId]
  );
  return { job: job.rows[0], items: items.rows };
}

const CDN_191_UPDATE_CONFIRMATION = "Confirmo que desejo atualizar os fluxos da CDN 191 e remover os fluxos antigos dos canais alterados.";

export async function applyCdnMigrationItems(input: { jobId: string; itemIds: string[]; confirmationText?: string; userId?: string | null; ip?: string | null }) {
  const job = await getCdnMigrationJob(input.jobId);
  const destination = await getDestinationCredentials(job.job.destination_id);
  const source = await getMigrationSource(job.job.source_id || "current");
  const provider = new CdntvWebProvider(destination.credentials);
  const destinationSession = await createCdnSessionFromConfig(destination.credentials);
  const items = await query<{
    id: string;
    source_external_id: string | null;
    source_name: string;
    source_group: string | null;
    source_stream_url: string;
    source_number: number | null;
    source_logo_url: string | null;
    destination_channel_id: string | null;
    destination_name: string | null;
    action: "create" | "update" | "ignore";
    apply_status: string;
    old_streams: CdnStream[] | null;
  }>(
    `SELECT id, source_external_id, source_name, source_group, source_stream_url, source_number, source_logo_url, destination_channel_id, destination_name, action, apply_status, old_streams
     FROM cdn_migration_items
     WHERE job_id=$1 AND id=ANY($2::uuid[]) AND action IN ('create','update')`,
    [input.jobId, input.itemIds]
  );
  if (!items.rowCount) throw new Error("Nenhum item selecionado para aplicar");
  const invalidProtocol = items.rows.find((item) => !isHttpHttpsHlsMigrationStream(item.source_stream_url));
  if (invalidProtocol) {
    throw new Error(`Fluxo ${invalidProtocol.source_name} bloqueado: somente HTTP/HTTPS/HLS/M3U pode ser aplicado nesta migracao`);
  }
  if (items.rows.some((item) => item.action === "update") && input.confirmationText !== CDN_191_UPDATE_CONFIRMATION) {
    throw new Error("Confirmacao final obrigatoria ausente ou invalida para atualizar fluxos e remover antigos na CDN destino");
  }

  await query("UPDATE cdn_migration_jobs SET status='applying', mode='apply', started_at=coalesce(started_at, now()), updated_at=now() WHERE id=$1", [input.jobId]);
  const results: Array<{ id: string; status: string; error?: string }> = [];
  for (const item of items.rows) {
    try {
      let destinationChannelId = item.destination_channel_id;
      if (item.action === "create") {
        const logoUrl = item.source_logo_url || await sourceLogoUrlByExternalId(source, item.source_external_id).catch(() => null);
        const created = await provider.createChannel({
          name: item.source_name,
          number: item.source_number,
          logoUrl,
          streamUrl: item.source_stream_url,
          streamType: inferStreamType(item.source_stream_url)
        });
        destinationChannelId = created.externalId;
        await syncItemCategories(destinationSession, destinationChannelId, parseStoredCategories(item.source_group));
        await query(
          "UPDATE cdn_migration_items SET destination_channel_id=$2, destination_name=$3, destination_status='created' WHERE id=$1",
          [item.id, destinationChannelId, item.source_name]
        );
      }
      if (!destinationChannelId) throw new Error("Canal destino nao mapeado");
      const applied = item.action === "create"
        ? { group: "1", oldStreams: [] }
        : await provider.updateChannelStream(destinationChannelId, {
        streamUrl: item.source_stream_url,
        streamType: inferStreamType(item.source_stream_url)
      });
      const oldStreamDeletion = item.action === "update"
        ? await deleteOldDestinationStreamsAfterValidatedUpdate({
          provider,
          session: destinationSession,
          destinationChannelId,
          newStreamUrl: item.source_stream_url,
          oldStreams: applied.oldStreams
        })
        : { status: "not_required", deleted: [], error: null };
      const previousOldStreams = Array.isArray(item.old_streams) ? item.old_streams : [];
      const backupOldStreams = item.action === "update" && previousOldStreams.length ? previousOldStreams : applied.oldStreams;
      await upsertChannelLink({
        jobId: input.jobId,
        sourceId: job.job.source_id || null,
        sourceName: job.job.external_source_name || job.job.source_name || "CDN monitorada atual",
        destinationId: job.job.destination_id,
        sourceExternalId: String(item.source_external_id || ""),
        sourceNameChannel: item.source_name,
        destinationExternalId: destinationChannelId,
        destinationNameChannel: item.destination_name || item.source_name,
        action: item.action,
        streamUrl: item.source_stream_url
      });
      await query(
        `UPDATE cdn_migration_items
         SET apply_status='applied', old_streams=$2, new_group=$3, error_message=$4,
          old_streams_deleted=$5, old_streams_delete_status=$6, old_streams_delete_error=$7,
          applied_at=now(), updated_at=now()
         WHERE id=$1`,
        [
          item.id,
          JSON.stringify(backupOldStreams),
          applied.group,
          oldStreamDeletion.error,
          JSON.stringify(oldStreamDeletion.deleted),
          oldStreamDeletion.status,
          oldStreamDeletion.error
        ]
      );
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
        input.userId || null,
        "cdn_migration.item.applied",
        JSON.stringify({
          jobId: input.jobId,
          itemId: item.id,
          channel: item.source_name,
          destinationChannelId,
          newGroup: applied.group,
          action: item.action,
          oldStreamDeleteStatus: oldStreamDeletion.status,
          oldStreamsDeleted: oldStreamDeletion.deleted
        }),
        input.ip || null
      ]);
      if (oldStreamDeletion.deleted.length || oldStreamDeletion.error) {
        await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
          input.userId || null,
          "cdn_migration.old_streams.deleted",
          JSON.stringify({
            jobId: input.jobId,
            itemId: item.id,
            channel: item.source_name,
            destinationChannelId,
            newStreamUrl: item.source_stream_url,
            status: oldStreamDeletion.status,
            deleted: oldStreamDeletion.deleted,
            error: oldStreamDeletion.error
          }),
          input.ip || null
        ]);
      }
      results.push({ id: item.id, status: "applied" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "erro desconhecido";
      await query("UPDATE cdn_migration_items SET apply_status='failed', error_message=$2, updated_at=now() WHERE id=$1", [item.id, message]);
      results.push({ id: item.id, status: "failed", error: message });
    }
  }
  await refreshMigrationCounters(input.jobId);
  return { results, ...(await getCdnMigrationJob(input.jobId)) };
}

export async function exportCdnMigrationCsv(jobId: string) {
  const data = await getCdnMigrationJob(jobId);
  const lines = [
    ["Canal origem", "Status origem", "Fluxo origem", "Canal destino", "Confianca", "Acao", "Fluxo antigo sera excluido", "Exclusao fluxo antigo", "Aplicacao", "Erro"]
  ];
  for (const item of data.items) {
    const oldStreamWillBeDeleted = item.action === "update" && Boolean(item.stream_diff);
    lines.push([
      item.source_name,
      item.source_status,
      item.source_stream_url,
      item.destination_name || "",
      `${item.match_confidence}%`,
      item.action,
      oldStreamWillBeDeleted ? "sim" : "nao",
      item.old_streams_delete_status || "not_required",
      item.apply_status,
      item.error_message || ""
    ]);
  }
  return "\ufeff" + lines.map((row) => row.map(csvCell).join(";")).join("\n");
}

export async function syncCdnMigrationCategories(input: { jobId: string; userId?: string | null; ip?: string | null }) {
  const job = await getCdnMigrationJob(input.jobId);
  const destination = await getDestinationCredentials(job.job.destination_id);
  const sourceSession = await createCdnSessionFromConfig((await getMigrationSource(job.job.source_id || "current")).credentials);
  const destinationSession = await createCdnSessionFromConfig(destination.credentials);
  const sourceCatalog = await fetchCdnChannelCategoryCatalog(sourceSession);
  const sourceById = new Map(sourceCatalog.map((channel) => [channel.externalId, channel]));

  const usedNames = new Map<string, { name: string; rating: number }>();
  for (const item of job.items) {
    if (!item.destination_channel_id || item.action === "ignore") continue;
    const source = sourceById.get(String(item.source_external_id));
    for (const category of source?.categories || []) {
      const key = normalizeCategoryName(category.name);
      if (key && !usedNames.has(key)) usedNames.set(key, category);
    }
  }

  const destinationCategories = new Map((await listCdnCategoriesWithSession(destinationSession)).map((category) => [normalizeCategoryName(category.name), category]));
  const createdCategories: Array<{ id: string; name: string }> = [];
  for (const [key, category] of usedNames) {
    if (destinationCategories.has(key)) continue;
    const created = await createCdnCategoryWithSession(destinationSession, category);
    destinationCategories.set(key, created);
    createdCategories.push({ id: created.id, name: created.name });
  }

  const results: Array<{ itemId: string; channel: string; status: string; categories?: string[]; error?: string }> = [];
  for (const item of job.items) {
    if (!item.destination_channel_id || item.action === "ignore") continue;
    const source = sourceById.get(String(item.source_external_id));
    const categories = source?.categories || [];
    if (!categories.length) {
      results.push({ itemId: item.id, channel: item.source_name, status: "skipped", error: "Canal origem sem categoria" });
      continue;
    }
    const categoryIds = categories
      .map((category) => destinationCategories.get(normalizeCategoryName(category.name))?.id)
      .filter((id): id is string => Boolean(id));
    try {
      await updateCdnChannelCategoriesWithSession(destinationSession, item.destination_channel_id, categoryIds);
      results.push({ itemId: item.id, channel: item.source_name, status: "synced", categories: categories.map((category) => category.name) });
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
        input.userId || null,
        "cdn_migration.categories.synced",
        JSON.stringify({ jobId: input.jobId, itemId: item.id, channel: item.source_name, destinationChannelId: item.destination_channel_id, categories: categories.map((category) => category.name) }),
        input.ip || null
      ]);
    } catch (error) {
      results.push({ itemId: item.id, channel: item.source_name, status: "failed", error: error instanceof Error ? error.message : "erro desconhecido" });
    }
  }

  return {
    createdCategories,
    total: results.length,
    synced: results.filter((result) => result.status === "synced").length,
    skipped: results.filter((result) => result.status === "skipped").length,
    failed: results.filter((result) => result.status === "failed").length,
    results
  };
}

export async function rollbackLastCdnMigrationOperation(input: { jobId: string; userId?: string | null; ip?: string | null }) {
  const job = await getCdnMigrationJob(input.jobId);
  const destination = await getDestinationCredentials(job.job.destination_id);
  const provider = new CdntvWebProvider(destination.credentials);
  const session = await createCdnSessionFromConfig(destination.credentials);
  const rows = await query<{
    id: string;
    source_name: string;
    source_stream_url: string;
    destination_channel_id: string | null;
    action: string;
    old_streams: CdnStream[] | null;
  }>(
    `SELECT id, source_name, source_stream_url, destination_channel_id, action, old_streams
     FROM cdn_migration_items
     WHERE job_id=$1 AND apply_status='applied'
     ORDER BY applied_at DESC
     LIMIT 50`,
    [input.jobId]
  );
  const results: Array<{ itemId: string; channel: string; status: string; error?: string }> = [];
  for (const item of rows.rows) {
    if (item.action !== "update") {
      results.push({ itemId: item.id, channel: item.source_name, status: "skipped", error: "Rollback automatico de canal criado nao remove canal destino" });
      continue;
    }
    if (!item.destination_channel_id) {
      results.push({ itemId: item.id, channel: item.source_name, status: "skipped", error: "Canal destino ausente" });
      continue;
    }
    try {
      const current = await provider.listGroups(item.destination_channel_id);
      const created = current.find((stream) => normalizeStreamUri(stream.uri) === normalizeStreamUri(item.source_stream_url));
      if (created?.deleteHref) await deleteCdnStreamWithSession(session, created.deleteHref);
      for (const stream of item.old_streams || []) {
        if (!stream.uri) continue;
        const exists = (await provider.listGroups(item.destination_channel_id)).some((existing) => normalizeStreamUri(existing.uri) === normalizeStreamUri(stream.uri));
        if (!exists) {
          await createCdnStreamWithSession(session, item.destination_channel_id, {
            uri: stream.uri,
            type: inferStreamType(stream.uri),
            group: stream.group || "1"
          });
        }
      }
      await query("UPDATE cdn_migration_items SET apply_status='pending', error_message='Rollback aplicado', updated_at=now() WHERE id=$1", [item.id]);
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
        input.userId || null,
        "cdn_migration.item.rollback",
        JSON.stringify({ jobId: input.jobId, itemId: item.id, channel: item.source_name }),
        input.ip || null
      ]);
      results.push({ itemId: item.id, channel: item.source_name, status: "rolled_back" });
    } catch (error) {
      results.push({ itemId: item.id, channel: item.source_name, status: "failed", error: error instanceof Error ? error.message : "erro desconhecido" });
    }
  }
  await refreshMigrationCounters(input.jobId);
  return { results, ...(await getCdnMigrationJob(input.jobId)) };
}

function normalizeOptions(options: MigrationOptions) {
  return {
    stableOnly: Boolean(options.stableOnly),
    ignoreOffline: options.ignoreOffline !== false,
    ignoreUnstable: Boolean(options.ignoreUnstable),
    ignoreDisabled: options.ignoreDisabled !== false,
    allowCreate: Boolean(options.allowCreate),
    allowUpdate: options.allowUpdate !== false,
    overwrite: Boolean(options.overwrite),
    fullCompare: Boolean(options.fullCompare),
    limit: Math.min(Math.max(Number(options.limit || 500), 1), 1000)
  };
}

async function getDestinationRow(id: string, requireActive = true) {
  const row = await query<DestinationRow>(`SELECT * FROM cdn_destinations WHERE id=$1 ${requireActive ? "AND active=true" : ""}`, [id]);
  if (!row.rowCount) throw new Error("CDN destino nao encontrada ou inativa");
  return row.rows[0];
}

async function getDestinationCredentials(id: string, requireDestination = true) {
  const row = await getDestinationRow(id);
  if (requireDestination && !row.use_as_destination) throw new Error("CDN cadastrada nao esta liberada como destino");
  const credentials: CdnProviderCredentials = {
    baseUrl: row.base_url,
    username: row.username,
    password: decryptSecret(row.password_encrypted),
    originHost: row.origin_host,
    organizationName: row.organization_name,
    timeoutMs: env.COLLECT_TIMEOUT_MS
  };
  return { row, credentials };
}

type MigrationSource = {
  id: string | null;
  name: string;
  credentials: CdnProviderCredentials;
  current: boolean;
};

async function getMigrationSource(sourceId?: string | null): Promise<MigrationSource> {
  if (!sourceId || sourceId === "current") {
    return { id: null, name: "CDN monitorada atual", credentials: await getSourceCredentials(), current: true };
  }
  const source = await getDestinationCredentials(sourceId, false);
  if (!source.row.use_as_source) throw new Error("CDN cadastrada nao esta liberada como origem");
  return { id: source.row.id, name: source.row.name, credentials: source.credentials, current: false };
}

async function loadSourceChannels(limit: number, source: MigrationSource) {
  if (!source.current) {
    const provider = new CdntvWebProvider(source.credentials);
    const channels = (await provider.listChannels()).slice(0, limit);
    return channels.map((channel) => ({
      id: null,
      external_id: channel.externalId,
      number: channel.number,
      name: channel.name,
      normalized_status: channel.normalizedStatus,
      current_status: channel.rawStatus,
      disabled: channel.normalizedStatus === "disabled",
      output_url: channel.outputUrl || null,
      logo_url: channel.logoUrl || null
    })) satisfies SourceChannel[];
  }
  const rows = await query<SourceChannel>(
    `SELECT c.id, c.external_id, c.number, c.name, c.normalized_status, c.current_status,
      c.logo_url,
      EXISTS(SELECT 1 FROM disabled_channels d WHERE d.channel_id=c.id AND d.status='disabled') disabled
     FROM channels c
     WHERE c.external_id IS NOT NULL
     ORDER BY c.number NULLS LAST, c.name
     LIMIT $1`,
    [limit]
  );
  const settings = await getSmartOrderSettings().catch(() => ({ enabled: false }));
  if (!settings.enabled || !("audiencePeriod" in settings)) return rows.rows;
  const ordered = await buildSmartChannelOrder(rows.rows.map((row) => ({
    ...row,
    externalId: row.external_id,
    normalizedStatus: row.normalized_status
  })), { settings, sampleNow: false }).catch(() => null);
  return ordered ? ordered.items.map((item) => ({
    id: item.id,
    external_id: item.external_id,
    number: item.number,
    name: item.name,
    normalized_status: item.normalized_status,
    current_status: item.current_status,
    disabled: item.disabled,
    logo_url: item.logo_url || null
  })) : rows.rows;
}

async function sourceOutputUrlsByExternalId(source: MigrationSource, sourceChannels?: SourceChannel[]) {
  const fromLoaded = new Map((sourceChannels || []).map((channel) => [channel.external_id, channel.output_url || null]).filter((item): item is [string, string] => Boolean(item[1])));
  if (fromLoaded.size) return fromLoaded;
  const provider = new CdntvWebProvider(source.credentials);
  const channels = await provider.listChannels();
  return new Map(channels.map((channel) => [channel.externalId, channel.outputUrl || null]).filter((item): item is [string, string] => Boolean(item[1])));
}

async function sourceCategoriesByExternalId(source: MigrationSource) {
  const session = await createCdnSessionFromConfig(source.credentials);
  const catalog = await fetchCdnChannelCategoryCatalog(session);
  return new Map(catalog.map((entry) => [entry.externalId, entry.categories]));
}

async function sourceLogoUrlByExternalId(source: MigrationSource, externalId?: string | null) {
  const id = String(externalId || "").trim();
  if (!/^\d+$/.test(id)) return null;
  const session = await createCdnSessionFromConfig(source.credentials);
  const page = await fetchCdnPathWithSession(session, `/origin/channel/view?id=${encodeURIComponent(id)}`);
  const image = page.html.match(/<img\b[^>]*id=["']channel-logo["'][^>]*>/i)?.[0] || "";
  const src = image.match(/\bsrc=["']([^"']+)["']/i)?.[1]?.replace(/&amp;/g, "&") || "";
  if (!src || /favicon|avatar/i.test(src)) return null;
  return new URL(src, source.credentials.baseUrl).toString();
}

async function getSourceCredentials() {
  const fullSettings = await getSettings();
  const username = fullSettings["cdn.username"] || env.CDN_USERNAME;
  const password = fullSettings["cdn.password"] || env.CDN_PASSWORD;
  if (!username || !password) throw new Error("Credenciais da CDN origem ausentes para gerar URLs de saida");
  return {
    baseUrl: fullSettings["cdn.baseUrl"] || env.CDN_BASE_URL,
    username,
    password,
    originHost: fullSettings["cdn.originHost"] || env.CDN_ORIGIN_HOST,
    organizationName: fullSettings["cdn.organizationName"] || "Main Org.",
    timeoutMs: env.COLLECT_TIMEOUT_MS
  } satisfies CdnProviderCredentials;
}

function filterReason(channel: SourceChannel, options: ReturnType<typeof normalizeOptions>) {
  if (channel.disabled && options.ignoreDisabled) return "Canal desligado/desativado manualmente na origem";
  if (channel.normalized_status === "disabled" && options.ignoreDisabled) return "Canal desligado manualmente na origem";
  if (channel.normalized_status === "offline" && options.ignoreOffline) return "Canal offline na origem";
  if (channel.normalized_status === "unstable" && options.ignoreUnstable) return "Canal unstable na origem";
  if (options.stableOnly && channel.normalized_status !== "stable") return "Modo somente Stable ativo";
  return null;
}

function bestDestinationMatch(source: SourceChannel, destinationChannels: CdnProviderChannel[]) {
  let best: { channel: CdnProviderChannel | null; score: number } = { channel: null, score: 0 };
  const sourceKey = normalizeChannelKey(source.name);
  for (const channel of destinationChannels) {
    if (channel.externalId && source.external_id && channel.externalId === source.external_id) return { channel, score: 100 };
    const exact = normalizeChannelKey(channel.name) === sourceKey ? 100 : scoreChannelName(source.name, channel.name);
    if (exact > best.score) best = { channel, score: exact };
  }
  return best.score >= 82 ? best : { channel: null, score: best.score };
}

function parseStoredCategories(value: string | null) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.map((item) => ({ name: String(item.name || "").trim(), rating: Number(item.rating || 0) })).filter((item) => item.name)
      : [];
  } catch {
    return [];
  }
}

async function syncItemCategories(session: Awaited<ReturnType<typeof createCdnSessionFromConfig>>, destinationChannelId: string, categories: Array<{ name: string; rating: number }>) {
  if (!categories.length) return { categoryIds: [] as string[] };
  const destinationCategories = new Map((await listCdnCategoriesWithSession(session)).map((category) => [normalizeCategoryName(category.name), category]));
  const ids: string[] = [];
  for (const category of categories) {
    const key = normalizeCategoryName(category.name);
    let destination = destinationCategories.get(key);
    if (!destination) {
      destination = await createCdnCategoryWithSession(session, category);
      destinationCategories.set(key, destination);
    }
    ids.push(destination.id);
  }
  return updateCdnChannelCategoriesWithSession(session, destinationChannelId, ids);
}

async function listDestinationCategoryKeys(credentials: CdnProviderCredentials) {
  const session = await createCdnSessionFromConfig(credentials);
  return new Set((await listCdnCategoriesWithSession(session)).map((category) => normalizeCategoryName(category.name)));
}

async function safeDestinationStreams(provider: CdntvWebProvider, externalId: string) {
  try {
    return { streams: await provider.listGroups(externalId), error: null as string | null };
  } catch (error) {
    return { streams: [] as CdnStream[], error: error instanceof Error ? error.message : "erro desconhecido" };
  }
}

/**
 * ALTERAÇÃO: Exclusão segura dos fluxos antigos após atualização CDN origem -> destino.
 * MOTIVO: A CDN destino deve manter só o fluxo novo quando a aplicação for validada,
 * mas nunca remover entradas antigas se a criação/validação do novo fluxo falhar.
 * IMPACTO: Remove somente inputs antigos do canal alterado, preservando canal,
 * categoria, logo e backup em `old_streams` para rollback.
 * DATA: 07/06/2026
 */
async function deleteOldDestinationStreamsAfterValidatedUpdate(input: {
  provider: CdntvWebProvider;
  session: Awaited<ReturnType<typeof createCdnSessionFromConfig>>;
  destinationChannelId: string;
  newStreamUrl: string;
  oldStreams: CdnStream[];
}) {
  const currentStreams = await input.provider.listGroups(input.destinationChannelId);
  if (!streamExists(currentStreams, input.newStreamUrl)) {
    throw new Error("Fluxo novo nao foi validado no destino; exclusao dos fluxos antigos bloqueada");
  }

  const newUri = normalizeStreamUri(input.newStreamUrl);
  const newStream = currentStreams.find((stream) => normalizeStreamUri(stream.uri) === newUri) || null;
  const candidates = input.oldStreams.filter((stream) => {
    const oldUri = normalizeStreamUri(stream.uri);
    if (oldUri === newUri) return false;
    return currentStreams.some((current) => {
      if (newStream?.id && current.id === newStream.id) return false;
      return current.id === stream.id || normalizeStreamUri(current.uri) === oldUri;
    });
  });
  if (!candidates.length) return { status: "not_required", deleted: [] as Array<Record<string, unknown>>, error: null as string | null };

  const deleted: Array<Record<string, unknown>> = [];
  const failures: string[] = [];
  for (const stream of candidates) {
    if (!stream.deleteHref) {
      failures.push(`entrada ${stream.id || "-"} sem link de exclusao`);
      continue;
    }
    try {
      await deleteCdnStreamWithSession(input.session, streamDeleteHrefForChannel(stream.deleteHref, input.destinationChannelId));
      deleted.push({
        id: stream.id,
        group: stream.group,
        typeLabel: stream.typeLabel,
        uri: stream.uri
      });
    } catch (error) {
      failures.push(`entrada ${stream.id || "-"}: ${error instanceof Error ? error.message : "erro desconhecido"}`);
    }
  }

  const remaining = await input.provider.listGroups(input.destinationChannelId);
  if (!streamExists(remaining, input.newStreamUrl)) {
    throw new Error("Fluxo novo sumiu apos limpeza; rollback manual recomendado antes de novas alteracoes");
  }
  const status = failures.length
    ? deleted.length ? "partial" : "failed"
    : deleted.length ? "deleted" : "not_required";
  return {
    status,
    deleted,
    error: failures.length ? failures.join("; ") : null
  };
}

function streamExists(streams: CdnStream[], url: string) {
  const expected = normalizeStreamUri(url);
  return streams.some((stream) => normalizeStreamUri(stream.uri) === expected);
}

function streamDeleteHrefForChannel(deleteHref: string, channelExternalId: string) {
  const separator = deleteHref.includes("?") ? "&" : "?";
  return /[?&]ch_id=/i.test(deleteHref) ? deleteHref : `${deleteHref}${separator}ch_id=${encodeURIComponent(channelExternalId)}`;
}

function normalizeStreamUri(value: string) {
  return String(value || "").trim().replace(/\/+$/, "").toLowerCase();
}

/**
 * ALTERAÇÃO: Restrição da migração 45 -> 191 para fluxos HTTP/HTTPS/HLS/M3U.
 * MOTIVO: A operação confirmada deve substituir apenas fluxos web/HLS,
 * evitando misturar RTMP/RTSP/SRT na CDN destino.
 * IMPACTO: A prévia ignora protocolos fora do escopo e a aplicação bloqueia bypass via API.
 * DATA: 07/06/2026
 */
function isHttpHttpsHlsMigrationStream(value: string) {
  const stream = normalizeStreamUri(value);
  return /^https?:\/\//.test(stream)
    || /^hls:\/\//.test(stream)
    || /\.m3u8(?:[?#]|$)/.test(stream)
    || /\/hls(?:\/|$)/.test(stream)
    || /\.m3u(?:[?#]|$)/.test(stream);
}

async function upsertChannelLink(input: {
  jobId: string;
  sourceId: string | null;
  sourceName: string;
  sourceExternalId: string;
  sourceNameChannel: string;
  destinationId: string;
  destinationExternalId: string;
  destinationNameChannel: string;
  action: string;
  streamUrl: string;
}) {
  if (!input.sourceExternalId || !input.destinationExternalId) return;
  await query(
    `INSERT INTO cdn_channel_links(source_id, source_key, source_name, source_external_id, source_channel_name, destination_id,
      destination_external_id, destination_channel_name, last_job_id, last_action, last_stream_url)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (source_key, source_external_id, destination_id)
     DO UPDATE SET
      source_id=EXCLUDED.source_id,
      source_name=EXCLUDED.source_name,
      source_channel_name=EXCLUDED.source_channel_name,
      destination_external_id=EXCLUDED.destination_external_id,
      destination_channel_name=EXCLUDED.destination_channel_name,
      last_job_id=EXCLUDED.last_job_id,
      last_action=EXCLUDED.last_action,
      last_stream_url=EXCLUDED.last_stream_url,
      last_synced_at=now(),
      updated_at=now()`,
    [
      input.sourceId,
      input.sourceId || "current",
      input.sourceName,
      input.sourceExternalId,
      input.sourceNameChannel,
      input.destinationId,
      input.destinationExternalId,
      input.destinationNameChannel,
      input.jobId,
      input.action,
      input.streamUrl
    ]
  );
}

async function refreshMigrationCounters(jobId: string) {
  await query(
    `UPDATE cdn_migration_jobs SET
      total_items=(SELECT count(*)::int FROM cdn_migration_items WHERE job_id=$1),
      create_items=(SELECT count(*)::int FROM cdn_migration_items WHERE job_id=$1 AND action='create'),
      update_items=(SELECT count(*)::int FROM cdn_migration_items WHERE job_id=$1 AND action='update'),
      ignored_items=(SELECT count(*)::int FROM cdn_migration_items WHERE job_id=$1 AND action='ignore'),
      applied_items=(SELECT count(*)::int FROM cdn_migration_items WHERE job_id=$1 AND apply_status='applied'),
      failed_items=(SELECT count(*)::int FROM cdn_migration_items WHERE job_id=$1 AND (apply_status='failed' OR old_streams_delete_status IN ('partial','failed'))),
      status=CASE
        WHEN (SELECT count(*) FROM cdn_migration_items WHERE job_id=$1 AND (apply_status='failed' OR old_streams_delete_status IN ('partial','failed'))) > 0 THEN 'partial'
        WHEN status='applying' AND (SELECT count(*) FROM cdn_migration_items WHERE job_id=$1 AND apply_status='pending') = 0 THEN 'completed'
        ELSE status
      END,
      finished_at=CASE
        WHEN status='applying' AND (SELECT count(*) FROM cdn_migration_items WHERE job_id=$1 AND apply_status='pending') = 0 THEN now()
        ELSE finished_at
      END,
      updated_at=now()
     WHERE id=$1`,
    [jobId]
  );
}

function csvCell(value: unknown) {
  const text = String(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}
