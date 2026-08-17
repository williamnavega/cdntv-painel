import { Router } from "express";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { query } from "../db/pool.js";
import { authenticate, requireAdmin, requireOperator } from "../middleware/auth.js";
import { getPublicSettings, setSetting } from "../services/settings.service.js";
import { runCollection } from "../services/collector.service.js";
import { normalizePhone } from "../services/evolution-whatsapp.provider.js";
import { sendEmailNotification, sendWhatsAppNotification } from "../services/notification.service.js";
import { sendValidationCode } from "../services/validation-code.service.js";
import { clearCdnDevices, clearCdnDevicesByLogin, fetchCdnSessionOptions, searchCdnDeviceAccounts, updateCdnSessionSettings } from "../services/cdn-devices.service.js";
import { buildAutomaticCdnM3u, buildUnifiedXuiM3u, buildXuiM3u, fetchAndParseM3u, scanCdnForM3uLinks } from "../services/m3u.service.js";
import { fetchChannelViewers } from "../services/cdn-viewers.service.js";
import { fetchCdnResources } from "../services/cdn-resources.service.js";
import { buildNocOverview, channelReliabilitySql } from "../services/noc.service.js";
import { analyzeM3uUpload, applyM3uBulkItems, createM3uBulkJob, getM3uBulkJob, listM3uBulkJobs } from "../services/m3u-bulk.service.js";
import { cleanupCdnStreamDuplicates, cleanupCdnStreamsById, createCdnStream, fetchCdnChannelStreams, previewCdnStreamDuplicates, updateCdnStream } from "../services/cdn-streams.service.js";
import { setCdnChannelPower } from "../services/cdn-channel-power.service.js";
import { badChannelsReportToExcelCsvBuffer, badChannelsReportToPdf, buildBadChannelsReport, normalizeReportPeriod } from "../services/report.service.js";
import { applyCdnMigrationItems, createCdnMigrationPreview, deleteCdnDestination, exportCdnMigrationCsv, getCdnMigrationJob, listCdnDestinations, listCdnMigrationJobs, listCdnMigrationSources, rollbackLastCdnMigrationOperation, saveCdnDestination, syncCdnMigrationCategories, testCdnDestination } from "../services/cdn-migration.service.js";
import { getCdnOrganizerJob, getSmartChannelOrganizationSettings, listCdnOrganizerJobs, previewCdnCategoryOrganization, previewSmartChannelOrganization, saveSmartChannelOrganizationSettings, startSortChannelsAzJob, startSortChannelsPriorityJob, startSortChannelsSmartJob, startSyncChannelCategoriesJob } from "../services/cdn-organizer.service.js";
import { getCdnStreamNormalizerJob, listCdnStreamNormalizerJobs, startCdnStreamNormalizerApply, startCdnStreamNormalizerDryRun, startCdnStreamNormalizerRollback } from "../services/cdn-stream-normalizer.service.js";
import { channelRestartStatus, runChannelRestartNow } from "../services/cdn-channel-restart.service.js";

export const apiRouter = Router();
apiRouter.use(authenticate);

apiRouter.get("/dashboard", async (_req, res, next) => {
  try {
    const [kpi, lastRun, hourly, falls, statusPie, runs, recentEvents, problemChannels, unstableRanking, channelConnections] = await Promise.all([
    query(`SELECT
      count(*)::int total,
      count(*) FILTER (WHERE normalized_status='stable')::int stable,
      count(*) FILTER (WHERE normalized_status='unstable')::int unstable,
      count(*) FILTER (WHERE normalized_status='offline')::int offline,
      count(*) FILTER (WHERE last_changed_at::date = CURRENT_DATE AND normalized_status <> 'stable')::int fallen_today
      FROM channels`),
    query("SELECT * FROM collection_runs ORDER BY started_at DESC LIMIT 1"),
    query(`SELECT date_trunc('hour', collected_at) AS bucket, count(DISTINCT channel_id)::int unstable
      FROM channel_samples WHERE collected_at > now() - interval '24 hours' AND normalized_status = 'unstable'
      GROUP BY 1 ORDER BY 1`),
    query(`SELECT c.name, count(e.id)::int falls FROM channel_events e JOIN channels c ON c.id=e.channel_id
      WHERE e.occurred_at > now() - interval '7 days' AND e.to_status <> 'stable'
      GROUP BY c.name ORDER BY falls DESC, c.name LIMIT 12`),
    query("SELECT normalized_status status, count(*)::int total FROM channels GROUP BY normalized_status")
    ,
    query(`SELECT date_trunc('hour', started_at) AS bucket,
      coalesce(round(avg(stable_channels))::int,0) stable,
      coalesce(round(avg(unstable_channels))::int,0) unstable,
      coalesce(round(avg(offline_channels))::int,0) offline
      FROM collection_runs WHERE started_at > now() - interval '24 hours' AND status='success'
      GROUP BY 1 ORDER BY 1`),
    query(`SELECT c.name, e.from_status, e.to_status, e.occurred_at
      FROM channel_events e JOIN channels c ON c.id=e.channel_id
      ORDER BY e.occurred_at DESC LIMIT 10`)
    ,
    query(`SELECT id, number, name, normalized_status, current_status, bitrate_kbps, runtime, last_seen_at,
      CASE WHEN unstable_since IS NULL THEN 0 ELSE EXTRACT(EPOCH FROM (now() - unstable_since))::int END unstable_seconds
      FROM channels
      WHERE normalized_status IN ('unstable', 'offline')
      ORDER BY
        CASE normalized_status WHEN 'unstable' THEN 0 WHEN 'offline' THEN 1 ELSE 2 END,
        unstable_since NULLS LAST,
        name
      LIMIT 30`)
    ,
    query(`WITH fall_stats AS (
        SELECT c.id, c.number, c.name,
          (SELECT count(*)::int FROM channel_events e WHERE e.channel_id=c.id AND e.to_status <> 'stable' AND e.occurred_at > now() - interval '7 days') falls,
          (SELECT count(*)::int FROM alert_deliveries d WHERE d.channel_id=c.id AND d.status='sent' AND d.sent_at > now() - interval '7 days') alerts_sent,
          coalesce((
            SELECT sum(EXTRACT(EPOCH FROM (
              coalesce((
                SELECT e2.occurred_at FROM channel_events e2
                WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable'
                ORDER BY e2.occurred_at LIMIT 1
              ), now()) - e.occurred_at
            )))::int
            FROM channel_events e
            WHERE e.channel_id=c.id AND e.to_status <> 'stable' AND e.occurred_at > now() - interval '7 days'
          ), 0) downtime_seconds
        FROM channels c
      )
      SELECT * FROM fall_stats
      WHERE falls > 0 OR alerts_sent > 0 OR downtime_seconds > 0
      ORDER BY falls DESC, downtime_seconds DESC, alerts_sent DESC, name
      LIMIT 15`)
    ,
    fetchChannelViewers().catch((error) => ({ total: 0, source: error instanceof Error ? error.message : "Prometheus viewers indisponivel", channels: [] }))
  ]);
    res.json({ kpi: kpi.rows[0], lastRun: lastRun.rows[0] || null, hourly: hourly.rows, falls: falls.rows, statusPie: statusPie.rows, runs: runs.rows, recentEvents: recentEvents.rows, problemChannels: problemChannels.rows, unstableRanking: unstableRanking.rows, channelConnections });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/audience", async (_req, res, next) => {
  try {
    const [devices, channelViewers] = await Promise.all([
      fetchCdnSessionOptions().catch(() => ({ activeSessions: [] })),
      fetchChannelViewers().catch((error) => ({ total: 0, source: error instanceof Error ? error.message : "Prometheus viewers indisponivel", channels: [] }))
    ]);
    const names = channelViewers.channels.map((item) => item.name);
    const meta = names.length ? await query<{ name: string; number: number | null; normalized_status: string; runtime: string | null; last_seen_at: Date | null }>(
      `SELECT name, number, normalized_status, runtime, last_seen_at
       FROM channels
       WHERE name = ANY($1::text[])`,
      [names]
    ) : { rows: [] };
    const metaByName = new Map(meta.rows.map((row) => [row.name, row]));
    const ranking = channelViewers.channels.map((item) => ({ ...item, ...(metaByName.get(item.name) || {}) }));
    res.json({
      source: channelViewers.source,
      totalConnections: channelViewers.total,
      activeSessions: devices.activeSessions,
      channelViewers: ranking
    });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/ops-overview", async (_req, res, next) => {
  try {
    const [network, topTraffic, problems, deliveries, providers, lastRun] = await Promise.all([
      query(`SELECT
        coalesce(sum(bitrate_kbps),0)::int total_kbps,
        coalesce(sum(bitrate_kbps) FILTER (WHERE normalized_status='stable'),0)::int stable_kbps,
        coalesce(sum(bitrate_kbps) FILTER (WHERE normalized_status='unstable'),0)::int unstable_kbps,
        coalesce(sum(bitrate_kbps) FILTER (WHERE normalized_status='offline'),0)::int offline_kbps,
        count(*)::int total_channels
        FROM channels`),
      query(`SELECT number, name, normalized_status, bitrate_kbps, runtime, last_seen_at FROM channels ORDER BY bitrate_kbps DESC NULLS LAST LIMIT 15`),
      query(`SELECT id, number, name, normalized_status, bitrate_kbps,
        CASE WHEN unstable_since IS NULL THEN 0 ELSE EXTRACT(EPOCH FROM (now() - unstable_since))::int END unstable_seconds
        FROM channels WHERE normalized_status IN ('unstable','offline')
        ORDER BY CASE normalized_status WHEN 'unstable' THEN 0 ELSE 1 END, unstable_seconds DESC, name LIMIT 30`),
      query(`SELECT d.status, d.reason, d.destination, d.sent_at, c.name channel_name, e.to_status
        FROM alert_deliveries d
        LEFT JOIN channels c ON c.id=d.channel_id
        LEFT JOIN channel_events e ON e.id=d.event_id
        ORDER BY d.sent_at DESC LIMIT 30`),
      query(`SELECT
        count(*)::int total,
        count(*) FILTER (WHERE active=true)::int active,
        count(*) FILTER (WHERE active=true AND last_status='online')::int online,
        count(*) FILTER (WHERE active=true AND last_status='offline')::int offline
        FROM cdntv_providers`),
      query("SELECT * FROM collection_runs ORDER BY started_at DESC LIMIT 1")
    ]);
    res.json({ network: network.rows[0], topTraffic: topTraffic.rows, problems: problems.rows, deliveries: deliveries.rows, providers: providers.rows[0], lastRun: lastRun.rows[0] || null });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/noc/overview", async (_req, res, next) => {
  try {
    res.json(await buildNocOverview());
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/noc/reliability", async (req, res, next) => {
  try {
    const period = String(req.query.period || "7 days");
    const allowed = new Set(["24 hours", "7 days", "30 days"]);
    const result = await channelReliabilitySql(allowed.has(period) ? period : "7 days", 200);
    res.json({ period: allowed.has(period) ? period : "7 days", channels: result.rows });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/reports/bad-channels", async (req, res, next) => {
  try {
    const period = normalizeReportPeriod(req.query.period);
    const report = await buildBadChannelsReport(period);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "reports.bad_channels.viewed",
      JSON.stringify({ period, total: report.total }),
      req.ip
    ]);
    res.json(report);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/reports/bad-channels/export", async (req, res, next) => {
  try {
    const period = normalizeReportPeriod(req.query.period);
    const report = await buildBadChannelsReport(period);
    const csv = badChannelsReportToExcelCsvBuffer(report);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "reports.bad_channels.exported",
      JSON.stringify({ period, total: report.total, format: "csv" }),
      req.ip
    ]);
    const fileDate = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-16le");
    res.setHeader("Content-Disposition", `attachment; filename="relatorio-canais-ruins-${fileDate}.csv"`);
    res.send(csv);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/reports/bad-channels/export.pdf", async (req, res, next) => {
  try {
    const period = normalizeReportPeriod(req.query.period);
    const report = await buildBadChannelsReport(period);
    const pdf = await badChannelsReportToPdf(report);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "reports.bad_channels.exported",
      JSON.stringify({ period, total: report.total, format: "pdf" }),
      req.ip
    ]);
    const fileDate = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="relatorio-canais-ruins-${fileDate}.pdf"`);
    res.send(pdf);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/maintenance-windows", requireAdmin, async (_req, res) => {
  const rows = await query(
    `SELECT m.*, c.name channel_name
     FROM maintenance_windows m
     LEFT JOIN channels c ON c.id=m.channel_id
     ORDER BY m.active DESC, m.starts_at DESC LIMIT 200`
  );
  res.json({ windows: rows.rows });
});

apiRouter.post("/maintenance-windows", requireAdmin, async (req, res) => {
  const body = z.object({
    title: z.string().min(2),
    scope: z.enum(["global", "channel"]),
    channelId: z.string().uuid().optional().nullable(),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    active: z.boolean().default(true),
    notes: z.string().optional()
  }).parse(req.body);
  if (body.scope === "channel" && !body.channelId) return res.status(400).json({ error: "Canal obrigatório para manutenção por canal" });
  const row = await query(
    `INSERT INTO maintenance_windows(title, scope, channel_id, starts_at, ends_at, active, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [body.title, body.scope, body.scope === "channel" ? body.channelId : null, body.startsAt, body.endsAt, body.active, body.notes || null, req.user?.id || null]
  );
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "maintenance.created", JSON.stringify({ id: row.rows[0].id, title: body.title, scope: body.scope }), req.ip]);
  res.status(201).json({ window: row.rows[0] });
});

apiRouter.patch("/maintenance-windows/:id", requireAdmin, async (req, res) => {
  const body = z.object({ active: z.boolean() }).parse(req.body);
  const row = await query("UPDATE maintenance_windows SET active=$2, updated_at=now() WHERE id=$1 RETURNING *", [req.params.id, body.active]);
  if (!row.rowCount) return res.status(404).json({ error: "Janela de manutenção não encontrada" });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "maintenance.updated", JSON.stringify({ id: req.params.id, active: body.active }), req.ip]);
  res.json({ window: row.rows[0] });
});

apiRouter.get("/attention-channels", async (_req, res, next) => {
  try {
    const rows = await query(
      `WITH stats AS (
        SELECT c.id, c.number, c.name, c.normalized_status, c.last_seen_at,
          coalesce(r.muted,false) muted, coalesce(r.watch,false) watch, r.resolved_at,
          (SELECT count(*)::int FROM channel_events e WHERE e.channel_id=c.id AND e.to_status <> 'stable' AND e.occurred_at::date = CURRENT_DATE) falls_today,
          (SELECT count(*)::int FROM channel_events e WHERE e.channel_id=c.id AND e.to_status <> 'stable' AND e.occurred_at > now() - interval '7 days') falls_week,
          (SELECT max(e.occurred_at) FROM channel_events e WHERE e.channel_id=c.id AND e.to_status <> 'stable') last_fall,
          coalesce((
            SELECT sum(EXTRACT(EPOCH FROM (
              coalesce((SELECT e2.occurred_at FROM channel_events e2 WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable' ORDER BY e2.occurred_at LIMIT 1), now()) - e.occurred_at
            )))::int
            FROM channel_events e
            WHERE e.channel_id=c.id AND e.to_status <> 'stable' AND e.occurred_at::date = CURRENT_DATE
          ), 0) downtime_today,
          coalesce((
            SELECT max(EXTRACT(EPOCH FROM (
              coalesce((SELECT e2.occurred_at FROM channel_events e2 WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable' ORDER BY e2.occurred_at LIMIT 1), now()) - e.occurred_at
            )))::int
            FROM channel_events e
            WHERE e.channel_id=c.id AND e.to_status <> 'stable' AND e.occurred_at::date = CURRENT_DATE
          ), 0) longest_today,
          (SELECT count(*)::int FROM alert_deliveries d WHERE d.channel_id=c.id AND d.status='sent' AND d.sent_at::date = CURRENT_DATE) alerts_today
        FROM channels c
        LEFT JOIN channel_alert_rules r ON r.channel_id=c.id
      )
      SELECT *,
        CASE
          WHEN (normalized_status IN ('unstable','offline') AND (falls_today > 5 OR downtime_today > 1800)) THEN 'Crítico'
          WHEN falls_today > 5 OR downtime_today > 1800 THEN 'Alto'
          WHEN falls_today >= 3 OR downtime_today > 600 THEN 'Médio'
          ELSE 'Baixo'
        END severity
      FROM stats
      WHERE falls_today > 0 OR falls_week > 0 OR normalized_status IN ('unstable','offline') OR muted=true OR watch=true
      ORDER BY
        CASE
          WHEN (normalized_status IN ('unstable','offline') AND (falls_today > 5 OR downtime_today > 1800)) THEN 0
          WHEN falls_today > 5 OR downtime_today > 1800 THEN 1
          WHEN falls_today >= 3 OR downtime_today > 600 THEN 2
          ELSE 3
        END,
        falls_today DESC, downtime_today DESC, name
      LIMIT 200`
    );
    res.json({ channels: rows.rows });
  } catch (error) {
    next(error);
  }
});

apiRouter.patch("/attention-channels/:id", requireAdmin, async (req, res) => {
  const body = z.object({
    muted: z.boolean().optional(),
    watch: z.boolean().optional(),
    resolved: z.boolean().optional(),
    notes: z.string().optional()
  }).parse(req.body);
  const existing = await query("SELECT id FROM channels WHERE id=$1", [req.params.id]);
  if (!existing.rowCount) return res.status(404).json({ error: "Canal nao encontrado" });
  const row = await query(
    `INSERT INTO channel_alert_rules(channel_id, muted, watch, resolved_at, notes, updated_at)
     VALUES ($1,coalesce($2,false),coalesce($3,false),CASE WHEN $4::boolean THEN now() ELSE NULL END,$5,now())
     ON CONFLICT (channel_id) DO UPDATE SET
       muted=coalesce($2, channel_alert_rules.muted),
       watch=coalesce($3, channel_alert_rules.watch),
       resolved_at=CASE WHEN $4::boolean THEN now() ELSE channel_alert_rules.resolved_at END,
       notes=coalesce($5, channel_alert_rules.notes),
       updated_at=now()
     RETURNING *`,
    [req.params.id, body.muted ?? null, body.watch ?? null, body.resolved ?? false, body.notes || null]
  );
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "channel.attention.updated", JSON.stringify({ channelId: req.params.id, ...body }), req.ip]);
  res.json({ rule: row.rows[0] });
});

apiRouter.get("/channels", async (req, res) => {
  const page = Math.max(Number(req.query.page || 1), 1);
  const limit = Math.min(Math.max(Number(req.query.limit || 25), 1), 100);
  const search = String(req.query.search || "");
  const status = String(req.query.status || "");
  const where = ["($1 = '' OR name ILIKE '%' || $1 || '%')", "($2 = '' OR normalized_status = $2)"];
  const params = [search, status, limit, (page - 1) * limit];
  const [rows, total, summary, lastRun] = await Promise.all([
    query(
      `SELECT c.*,
        (SELECT count(*)::int FROM channel_events e WHERE e.channel_id=c.id AND e.to_status <> 'stable') falls,
        CASE WHEN c.unstable_since IS NULL THEN 0 ELSE EXTRACT(EPOCH FROM (now() - c.unstable_since))::int END unstable_seconds
       FROM channels c WHERE ${where.join(" AND ")}
       ORDER BY c.number NULLS LAST, c.name LIMIT $3 OFFSET $4`,
      params
    ),
    query<{ total: number }>(`SELECT count(*)::int total FROM channels WHERE ${where.join(" AND ")}`, [search, status]),
    query<{ total: number; stable: number; unstable: number; offline: number; disabled: number }>(
      `SELECT
        count(*)::int total,
        count(*) FILTER (WHERE normalized_status='stable')::int stable,
        count(*) FILTER (WHERE normalized_status='unstable')::int unstable,
        count(*) FILTER (WHERE normalized_status='offline')::int offline,
        count(*) FILTER (WHERE normalized_status='disabled')::int disabled
       FROM channels`
    ),
    query<{ finished_at: Date | null; status: string }>(
      "SELECT finished_at, status FROM collection_runs ORDER BY started_at DESC LIMIT 1"
    )
  ]);
  res.json({
    data: rows.rows,
    total: total.rows[0].total,
    page,
    limit,
    summary: {
      ...summary.rows[0],
      attention: Number(summary.rows[0]?.unstable || 0) + Number(summary.rows[0]?.offline || 0),
      last_collection_at: lastRun.rows[0]?.finished_at || null,
      last_collection_status: lastRun.rows[0]?.status || null
    }
  });
});

apiRouter.get("/channels/:id/history", async (req, res) => {
  const samples = await query(
    "SELECT collected_at, normalized_status, raw_status, bitrate_kbps, runtime FROM channel_samples WHERE channel_id=$1 ORDER BY collected_at DESC LIMIT 200",
    [req.params.id]
  );
  const events = await query(
    "SELECT from_status, to_status, occurred_at FROM channel_events WHERE channel_id=$1 ORDER BY occurred_at DESC LIMIT 100",
    [req.params.id]
  );
  res.json({ samples: samples.rows, events: events.rows });
});

apiRouter.post("/collect-now", requireAdmin, async (_req, res, next) => {
  try {
    res.json(await runCollection());
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-devices/options", requireAdmin, async (req, res, next) => {
  try {
    res.json(await fetchCdnSessionOptions({ refresh: String(req.query.refresh || "false") === "true" }));
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-devices/search", requireAdmin, async (req, res, next) => {
  try {
    const term = z.string().min(3).parse(String(req.query.term || ""));
    const accounts = await searchCdnDeviceAccounts(term);
    res.json({ accounts });
  } catch (error) {
    next(error);
  }
});

apiRouter.put("/cdn-devices/session", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({ lifetime: z.number().int().min(30).max(864000), economic: z.boolean() }).parse(req.body);
    res.json(await updateCdnSessionSettings(body));
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-devices/clear", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({ ids: z.array(z.string()).default([]) }).parse(req.body);
    const result = await clearCdnDevices(body.ids);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn.devices.clear",
      JSON.stringify({ ids: body.ids, cleared: result.cleared }),
      req.ip
    ]);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-devices/clear-login", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({ login: z.string().min(3) }).parse(req.body);
    const result = await clearCdnDevicesByLogin(body.login);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn.devices.clear_login",
      JSON.stringify({ login: body.login, cleared: result.cleared, matchedAccounts: result.matchedAccounts.map((account) => ({ id: account.id, username: account.username })) }),
      req.ip
    ]);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/m3u/scan-cdn", requireAdmin, async (req, res, next) => {
  try {
    const links = await scanCdnForM3uLinks();
    let imported = 0;
    if (String(req.query.save || "false") === "true") {
      await query(
        "DELETE FROM m3u_links WHERE provider_name='CDN TV' AND source_url NOT LIKE '%/chunks.m3u8' AND notes ILIKE 'Importado automaticamente da busca CDN%'"
      );
      for (const link of links) {
        const sourceUrl = normalizeStreamUrl(link.url);
        const existing = await query<{ id: string }>("SELECT id FROM m3u_links WHERE source_url=$1 LIMIT 1", [sourceUrl]);
        if (existing.rowCount) {
          await query(
            "UPDATE m3u_links SET name=$2, provider_name=$3, active=true, notes=$4, updated_at=now() WHERE id=$1",
            [existing.rows[0].id, link.label || "Canal CDN", "CDN TV", `Importado automaticamente da busca CDN em ${link.page}`]
          );
        } else {
          await query(
            "INSERT INTO m3u_links(name, provider_name, source_url, active, notes) VALUES ($1,$2,$3,true,$4)",
            [link.label || "Canal CDN", "CDN TV", sourceUrl, `Importado automaticamente da busca CDN em ${link.page}`]
          );
        }
        imported += 1;
      }
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "m3u.scan.imported", JSON.stringify({ found: links.length, imported }), req.ip]);
    }
    res.json({ links, imported });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/m3u/links", requireAdmin, async (_req, res) => {
  const links = await query("SELECT * FROM m3u_links ORDER BY active DESC, name");
  res.json({ links: links.rows });
});

apiRouter.post("/m3u/links", requireAdmin, async (req, res) => {
  const body = z.object({
    name: z.string().min(1),
    providerName: z.string().optional(),
    sourceUrl: z.string().min(4),
    active: z.boolean().default(true),
    notes: z.string().optional()
  }).parse(req.body);
  const sourceUrl = normalizeStreamUrl(body.sourceUrl);
  const row = await query(
    `INSERT INTO m3u_links(name, provider_name, source_url, active, notes)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING *`,
    [body.name, body.providerName || null, sourceUrl, body.active, body.notes || null]
  );
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "m3u.link.created", JSON.stringify({ id: row.rows[0].id, name: body.name }), req.ip]);
  res.status(201).json({ link: row.rows[0] });
});

apiRouter.patch("/m3u/links/:id", requireAdmin, async (req, res) => {
  const body = z.object({
    name: z.string().min(1),
    providerName: z.string().optional(),
    sourceUrl: z.string().min(4),
    active: z.boolean(),
    notes: z.string().optional()
  }).parse(req.body);
  const sourceUrl = normalizeStreamUrl(body.sourceUrl);
  const row = await query(
    `UPDATE m3u_links SET name=$2, provider_name=$3, source_url=$4, active=$5, notes=$6, updated_at=now()
     WHERE id=$1 RETURNING *`,
    [req.params.id, body.name, body.providerName || null, sourceUrl, body.active, body.notes || null]
  );
  if (!row.rowCount) return res.status(404).json({ error: "Link M3U nao encontrado" });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "m3u.link.updated", JSON.stringify({ id: req.params.id, name: body.name }), req.ip]);
  res.json({ link: row.rows[0] });
});

apiRouter.delete("/m3u/links/:id", requireAdmin, async (req, res) => {
  const row = await query("DELETE FROM m3u_links WHERE id=$1 RETURNING id, name", [req.params.id]);
  if (!row.rowCount) return res.status(404).json({ error: "Link M3U nao encontrado" });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "m3u.link.deleted", JSON.stringify(row.rows[0]), req.ip]);
  res.json({ ok: true });
});

apiRouter.post("/m3u/links/:id/test", requireAdmin, async (req, res) => {
  const link = await query<{ source_url: string }>("SELECT source_url FROM m3u_links WHERE id=$1", [req.params.id]);
  if (!link.rowCount) return res.status(404).json({ error: "Link M3U nao encontrado" });
  try {
    const parsed = await fetchAndParseM3u(link.rows[0].source_url);
    await query("UPDATE m3u_links SET channel_count=$2, last_status='online', last_checked_at=now(), last_error=NULL WHERE id=$1", [req.params.id, parsed.entries.length]);
    res.json({ ok: true, channelCount: parsed.entries.length, sample: parsed.entries.slice(0, 10) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "erro desconhecido";
    await query("UPDATE m3u_links SET last_status='error', last_checked_at=now(), last_error=$2 WHERE id=$1", [req.params.id, message]);
    throw error;
  }
});

apiRouter.get("/m3u/links/:id/export", requireAdmin, async (req, res) => {
  const link = await query<{ source_url: string; name: string }>("SELECT source_url, name FROM m3u_links WHERE id=$1", [req.params.id]);
  if (!link.rowCount) return res.status(404).json({ error: "Link M3U nao encontrado" });
  const output = await buildXuiM3u(link.rows[0].source_url, {
    stableOnly: String(req.query.stableOnly || "false") === "true",
    removeOffline: String(req.query.removeOffline || "true") === "true"
  });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "m3u.xui.exported", JSON.stringify({ id: req.params.id, total: output.total, exported: output.exported }), req.ip]);
  res.setHeader("Content-Type", "audio/x-mpegurl; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${link.rows[0].name.replace(/[^a-z0-9_-]+/gi, "_")}.m3u"`);
  res.send(output.content);
});

apiRouter.get("/m3u/export-unified", requireAdmin, async (req, res) => {
  const output = await buildUnifiedXuiM3u({
    stableOnly: String(req.query.stableOnly || "false") === "true",
    removeOffline: String(req.query.removeOffline || "true") === "true"
  });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "m3u.xui.unified_exported", JSON.stringify({ sources: output.sources, total: output.total, exported: output.exported, errors: output.errors.length }), req.ip]);
  res.setHeader("Content-Type", "audio/x-mpegurl; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="cdn-tv-unificado.m3u"');
  res.send(output.content);
});

apiRouter.get("/m3u/cdn-auto/preview", requireAdmin, async (req, res, next) => {
  try {
    const output = await buildAutomaticCdnM3u({
      stableOnly: String(req.query.stableOnly || "false") === "true",
      removeOffline: true,
      activeOnly: String(req.query.activeOnly || "false") === "true"
    });
    res.json({ total: output.total, exported: output.exported, streamBase: output.streamBase });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/m3u/cdn-auto/export", requireAdmin, async (req, res, next) => {
  try {
    const output = await buildAutomaticCdnM3u({
      stableOnly: String(req.query.stableOnly || "false") === "true",
      removeOffline: true,
      activeOnly: String(req.query.activeOnly || "false") === "true"
    });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "m3u.cdn_auto.exported", JSON.stringify({ total: output.total, exported: output.exported, streamBase: output.streamBase, offlineExcluded: true, disabledExcluded: true }), req.ip]);
    res.setHeader("Content-Type", "audio/x-mpegurl; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="cdn-tv-auto.m3u"');
    res.send(output.content);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/m3u/bulk/jobs", requireAdmin, async (_req, res, next) => {
  try {
    res.json({ jobs: await listM3uBulkJobs() });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/m3u/bulk/jobs/:id", requireAdmin, async (req, res, next) => {
  try {
    res.json(await getM3uBulkJob(String(req.params.id)));
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/m3u/bulk/analyze-upload", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({ m3uText: z.string().min(10) }).parse(req.body);
    res.json(await analyzeM3uUpload(body.m3uText));
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/m3u/bulk/preview", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      name: z.string().min(2),
      mode: z.enum(["add", "replace"]),
      sourceUrl: z.string().url().optional().or(z.literal("")),
      m3uText: z.string().optional(),
      channelIds: z.array(z.string().uuid()).max(500).optional()
    }).parse(req.body);
    if (!body.sourceUrl && !body.m3uText?.trim()) return res.status(400).json({ error: "Informe a URL da M3U ou cole a lista" });
    const result = await createM3uBulkJob({
      name: body.name,
      mode: body.mode,
      sourceUrl: body.sourceUrl || undefined,
      m3uText: body.m3uText || undefined,
      channelIds: body.channelIds || undefined,
      createdBy: req.user?.id || null
    });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "m3u.bulk.preview_created",
      JSON.stringify({ jobId: result.job.id, name: body.name, mode: body.mode, selectedChannels: body.channelIds?.length || 0, total: result.job.total_items, matched: result.job.matched_items }),
      req.ip
    ]);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/m3u/bulk/jobs/:id/apply", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({ itemIds: z.array(z.string().uuid()).min(1).max(50) }).parse(req.body);
    const jobId = String(req.params.id);
    const result = await applyM3uBulkItems(jobId, body.itemIds);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "m3u.bulk.applied",
      JSON.stringify({ jobId, requested: body.itemIds.length, results: result.results }),
      req.ip
    ]);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-migration/destinations", requireAdmin, async (_req, res, next) => {
  try {
    res.json({ destinations: await listCdnDestinations() });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-migration/sources", requireAdmin, async (_req, res, next) => {
  try {
    res.json({ sources: await listCdnMigrationSources() });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-migration/destinations", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      name: z.string().min(2),
      baseUrl: z.string().url(),
      username: z.string().min(1),
      password: z.string().min(1),
      originHost: z.string().optional(),
      organizationName: z.string().optional(),
      active: z.boolean().default(true),
      useAsSource: z.boolean().optional(),
      useAsDestination: z.boolean().optional(),
      notes: z.string().optional().nullable()
    }).parse(req.body);
    const destination = await saveCdnDestination({ ...body, createdBy: req.user?.id || null });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn_migration.destination.created",
      JSON.stringify({ id: destination.id, name: destination.name, baseUrl: destination.base_url }),
      req.ip
    ]);
    res.status(201).json({ destination });
  } catch (error) {
    next(error);
  }
});

apiRouter.patch("/cdn-migration/destinations/:id", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      name: z.string().min(2),
      baseUrl: z.string().url(),
      username: z.string().min(1),
      password: z.string().optional(),
      originHost: z.string().optional(),
      organizationName: z.string().optional(),
      active: z.boolean().default(true),
      useAsSource: z.boolean().optional(),
      useAsDestination: z.boolean().optional(),
      notes: z.string().optional().nullable()
    }).parse(req.body);
    const destinationId = String(req.params.id);
    const destination = await saveCdnDestination({ ...body, id: destinationId, createdBy: req.user?.id || null });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn_migration.destination.updated",
      JSON.stringify({ id: destination.id, name: destination.name, active: destination.active }),
      req.ip
    ]);
    res.json({ destination });
  } catch (error) {
    next(error);
  }
});

apiRouter.delete("/cdn-migration/destinations/:id", requireAdmin, async (req, res, next) => {
  try {
    const destinationId = String(req.params.id);
    await deleteCdnDestination(destinationId);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn_migration.destination.deleted",
      JSON.stringify({ id: destinationId }),
      req.ip
    ]);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-migration/destinations/:id/test", requireAdmin, async (req, res, next) => {
  try {
    const destinationId = String(req.params.id);
    const result = await testCdnDestination(destinationId);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn_migration.destination.tested",
      JSON.stringify({ id: destinationId, ok: result.ok, channels: result.channels, error: result.error }),
      req.ip
    ]);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-migration/jobs", requireAdmin, async (_req, res, next) => {
  try {
    res.json({ jobs: await listCdnMigrationJobs() });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-migration/jobs/:id", requireAdmin, async (req, res, next) => {
  try {
    res.json(await getCdnMigrationJob(String(req.params.id)));
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-migration/preview", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      sourceId: z.string().optional().nullable(),
      destinationId: z.string().uuid(),
      options: z.object({
        stableOnly: z.boolean().optional(),
        ignoreOffline: z.boolean().optional(),
        ignoreUnstable: z.boolean().optional(),
        ignoreDisabled: z.boolean().optional(),
        allowCreate: z.boolean().optional(),
        allowUpdate: z.boolean().optional(),
        overwrite: z.boolean().optional(),
        fullCompare: z.boolean().optional(),
        limit: z.number().int().min(1).max(1000).optional()
      }).default({})
    }).parse(req.body);
    const result = await createCdnMigrationPreview({ sourceId: body.sourceId, destinationId: body.destinationId, options: body.options, createdBy: req.user?.id || null });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn_migration.preview.created",
      JSON.stringify({ jobId: result.job.id, sourceId: body.sourceId || "current", destinationId: body.destinationId, total: result.job.total_items }),
      req.ip
    ]);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-migration/jobs/:id/apply", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      itemIds: z.array(z.string().uuid()).min(1).max(50),
      confirmationText: z.string().optional()
    }).parse(req.body);
    const jobId = String(req.params.id);
    const result = await applyCdnMigrationItems({ jobId, itemIds: body.itemIds, confirmationText: body.confirmationText, userId: req.user?.id || null, ip: req.ip });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn_migration.job.applied",
      JSON.stringify({ jobId, selected: body.itemIds.length, applied: result.job.applied_items, failed: result.job.failed_items }),
      req.ip
    ]);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-migration/jobs/:id/sync-categories", requireAdmin, async (req, res, next) => {
  try {
    const result = await syncCdnMigrationCategories({
      jobId: String(req.params.id),
      userId: req.user?.id || null,
      ip: req.ip
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-migration/jobs/:id/rollback", requireAdmin, async (req, res, next) => {
  try {
    const result = await rollbackLastCdnMigrationOperation({
      jobId: String(req.params.id),
      userId: req.user?.id || null,
      ip: req.ip
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-migration/jobs/:id/export", requireAdmin, async (req, res, next) => {
  try {
    const jobId = String(req.params.id);
    const csv = await exportCdnMigrationCsv(jobId);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="migracao-cdn-${jobId}.csv"`);
    res.send(csv);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-organizer/jobs", requireAdmin, async (_req, res, next) => {
  try {
    res.json({ jobs: await listCdnOrganizerJobs() });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-organizer/jobs/:id", requireAdmin, async (req, res, next) => {
  try {
    const job = await getCdnOrganizerJob(String(req.params.id));
    if (!job) return res.status(404).json({ error: "Job de organização não encontrado" });
    res.json({ job });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-organizer/categories/preview", requireAdmin, async (_req, res, next) => {
  try {
    res.json(await previewCdnCategoryOrganization());
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-organizer/smart/settings", requireAdmin, async (_req, res, next) => {
  try {
    res.json({ settings: await getSmartChannelOrganizationSettings() });
  } catch (error) {
    next(error);
  }
});

apiRouter.put("/cdn-organizer/smart/settings", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      enabled: z.boolean().optional(),
      useCdnAudience: z.boolean().optional(),
      audiencePeriod: z.enum(["24h", "7d", "30d"]).optional(),
      prioritizeBahia: z.boolean().optional(),
      prioritizeSports: z.boolean().optional(),
      groupRadios: z.boolean().optional(),
      groupOpenBroadcasters: z.boolean().optional(),
      sortRestAz: z.boolean().optional()
    }).parse(req.body || {});
    const settings = await saveSmartChannelOrganizationSettings(body);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn.organizer.smart_settings.updated",
      JSON.stringify(settings),
      req.ip
    ]);
    res.json({ settings });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-organizer/smart/preview", requireAdmin, async (_req, res, next) => {
  try {
    res.json(await previewSmartChannelOrganization());
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-organizer/sort-numbers-az", requireAdmin, async (req, res, next) => {
  try {
    const job = await startSortChannelsAzJob({ userId: req.user?.id || null, ip: req.ip });
    res.status(202).json({ job });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-organizer/sort-numbers-priority", requireAdmin, async (req, res, next) => {
  try {
    const job = await startSortChannelsPriorityJob({ userId: req.user?.id || null, ip: req.ip });
    res.status(202).json({ job });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-organizer/sort-numbers-smart", requireAdmin, async (req, res, next) => {
  try {
    const job = await startSortChannelsSmartJob({ userId: req.user?.id || null, ip: req.ip });
    res.status(202).json({ job });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-organizer/sync-categories", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({ mode: z.enum(["merge", "replace"]).default("merge") }).parse(req.body || {});
    const job = await startSyncChannelCategoriesJob({ userId: req.user?.id || null, ip: req.ip, mode: body.mode });
    res.status(202).json({ job });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-channels/:externalId/power", requireOperator, async (req, res, next) => {
  try {
    const externalId = cdnNumericIdSchema.parse(req.params.externalId);
    const body = cdnChannelPowerSchema.parse(req.body || {});
    const result = await setCdnChannelPower(externalId, body.action);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      body.action === "turn-on" ? "cdn.channel.turn_on" : "cdn.channel.turn_off",
      JSON.stringify({
        externalId,
        action: body.action,
        cdnStatus: result.status
      }),
      req.ip
    ]);
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-streams/:externalId", requireOperator, async (req, res, next) => {
  try {
    const externalId = cdnNumericIdSchema.parse(req.params.externalId);
    const streams = await fetchCdnChannelStreams(externalId);
    res.json({ externalId, streams });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-streams/:externalId", requireOperator, async (req, res, next) => {
  try {
    const externalId = cdnNumericIdSchema.parse(req.params.externalId);
    const body = streamUpdateSchema.parse(req.body);
    const result = await createCdnStream(externalId, {
      uri: body.uri,
      type: body.type || undefined,
      group: body.group
    });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn.stream.created",
      JSON.stringify({
        externalId,
        type: result.type,
        group: result.group,
        uri: streamUriAuditSummary(body.uri)
      }),
      req.ip
    ]);
    res.status(201).json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

apiRouter.patch("/cdn-streams/:externalId/:streamId", requireOperator, async (req, res, next) => {
  try {
    const externalId = cdnNumericIdSchema.parse(req.params.externalId);
    const streamId = cdnNumericIdSchema.parse(req.params.streamId);
    const body = streamUpdateSchema.parse(req.body);
    const result = await updateCdnStream(externalId, streamId, {
      uri: body.uri,
      type: body.type || undefined,
      group: body.group
    });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn.stream.updated",
      JSON.stringify({
        externalId,
        streamId,
        type: result.type,
        group: result.group,
        uri: streamUriAuditSummary(body.uri)
      }),
      req.ip
    ]);
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-streams/:externalId/duplicates", requireAdmin, async (req, res, next) => {
  try {
    res.json(await previewCdnStreamDuplicates(String(req.params.externalId)));
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-streams/:externalId/duplicates/cleanup", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({ streamIds: z.array(z.string().min(1)).min(1).max(50) }).parse(req.body);
    const externalId = String(req.params.externalId);
    const result = await cleanupCdnStreamDuplicates(externalId, body.streamIds);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn.stream_duplicates.cleanup",
      JSON.stringify({ externalId, requested: body.streamIds.length, results: result.results }),
      req.ip
    ]);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-streams/manual-cleanup", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      externalId: z.string().min(1).optional(),
      streamIds: z.array(z.string().regex(/^\d+$/)).min(1).max(20)
    }).parse(req.body);
    const result = await cleanupCdnStreamsById(body.streamIds);
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
      req.user?.id || null,
      "cdn.streams.manual_cleanup",
      JSON.stringify({ externalId: body.externalId || null, requested: body.streamIds.length, results: result.results }),
      req.ip
    ]);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-stream-normalizer/jobs", requireAdmin, async (_req, res) => {
  res.json({ jobs: listCdnStreamNormalizerJobs() });
});

apiRouter.get("/cdn-stream-normalizer/jobs/:id", requireAdmin, async (req, res) => {
  const job = getCdnStreamNormalizerJob(String(req.params.id));
  if (!job) return res.status(404).json({ error: "Job de normalizacao nao encontrado" });
  res.json({ job });
});

apiRouter.post("/cdn-stream-normalizer/dry-run", requireAdmin, async (req, res) => {
  const job = startCdnStreamNormalizerDryRun({ userId: req.user?.id || null, ip: req.ip });
  res.status(202).json({ job });
});

apiRouter.post("/cdn-stream-normalizer/jobs/:id/apply", requireAdmin, async (req, res, next) => {
  try {
    const job = startCdnStreamNormalizerApply({ sourceJobId: String(req.params.id), userId: req.user?.id || null, ip: req.ip });
    res.status(202).json({ job });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/cdn-stream-normalizer/jobs/:id/rollback", requireAdmin, async (req, res, next) => {
  try {
    const job = startCdnStreamNormalizerRollback({ sourceJobId: String(req.params.id), userId: req.user?.id || null, ip: req.ip });
    res.status(202).json({ job });
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/audit-logs", requireAdmin, async (req, res) => {
  const action = String(req.query.action || "");
  const logs = await query(
    `SELECT a.*, u.email user_email, u.name user_name
     FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id
     WHERE ($1='' OR a.action ILIKE '%' || $1 || '%')
     ORDER BY a.created_at DESC LIMIT 300`,
    [action]
  );
  res.json({ logs: logs.rows });
});

apiRouter.get("/settings", requireAdmin, async (_req, res) => {
  res.json({ settings: await getPublicSettings() });
});

apiRouter.get("/channel-restart-automation", requireAdmin, async (_req, res, next) => {
  try {
    res.json(await channelRestartStatus());
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/channel-restart-automation/run-now", requireAdmin, async (req, res, next) => {
  try {
    const result = await runChannelRestartNow({ userId: req.user?.id || null, ip: req.ip });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

apiRouter.put("/settings", requireAdmin, async (req, res) => {
  const body = z.object({
    cdnBaseUrl: z.string().url(),
    cdnChannelPath: z.string().min(1),
    cdnOrganizationName: z.string().min(1),
    cdnUsername: z.string().min(1),
    cdnPassword: z.string().optional(),
    collectIntervalSeconds: z.number().int().min(30),
    alertsEnabled: z.boolean(),
    alertCooldownMinutes: z.number().int().min(1),
    alertMinProblemSeconds: z.number().int().min(0),
    alertMinRecoverySeconds: z.number().int().min(0),
    alertMaxPerChannelHour: z.number().int().min(1),
    alertMaxPerChannelDay: z.number().int().min(1),
    alertRecurringFallsPerHour: z.number().int().min(1),
    alertRecurringFallsPerDay: z.number().int().min(1),
    alertRecurringCooldownHours: z.number().int().min(1),
    alertSummaryEnabled: z.boolean(),
    alertSummaryTime1: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/),
    alertSummaryTime2: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/),
    alertSummarySendIfEmpty: z.boolean(),
    alertSummaryLimitMode: z.enum(["top10", "top20", "all"]),
    alertSummaryMaxChannels: z.number().int().min(1).max(200),
    alertNightlyEnabled: z.boolean(),
    alertNightlyTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/),
    alertNightlyTopChannels: z.number().int().min(1).max(50),
    alertNightlyTopVod: z.number().int().min(1).max(50),
    alertSendRecovery: z.boolean(),
    alertGroupThreshold: z.number().int().min(2),
    whatsappProvider: z.enum(["external_send", "evolution", "disabled"]),
    whatsappDestination: z.string().min(8),
    whatsappConnectionName: z.string().min(1),
    whatsappConnectionId: z.string().min(1),
    whatsappEvolutionServer: z.string().url().optional(),
    whatsappInstanceName: z.string().min(1).optional(),
    whatsappInstanceToken: z.string().optional(),
    emailEnabled: z.boolean(),
    emailSmtpHost: z.string().optional(),
    emailSmtpPort: z.number().int().positive(),
    emailSmtpSecure: z.boolean(),
    emailSmtpUser: z.string().optional(),
    emailSmtpPass: z.string().optional(),
    emailFrom: z.string().optional(),
    emailAdminNotify: z.string().email().optional().or(z.literal("")),
    emailBccDefault: z.string().optional(),
    emailResetTokenMinutes: z.number().int().min(5).max(240),
    nocWatchdogMaxDelayMinutes: z.number().int().min(1).max(120),
    nocMassOutageThreshold: z.number().int().min(2).max(500),
    nocBitrateDropPercent: z.number().int().min(10).max(95),
    nocBitrateDropMinSeconds: z.number().int().min(0).max(3600),
    nocBitrateMinBaselineKbps: z.number().int().min(1).max(1000000),
    channelRestartEnabled: z.boolean(),
    channelStartDisabled: z.boolean().default(true),
    channelRestartTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/),
    channelRestartTimezone: z.string().min(1),
    channelRestartWindowMinutes: z.number().int().min(5).max(240)
  }).parse(req.body);
  await setSetting("cdn.baseUrl", body.cdnBaseUrl);
  await setSetting("cdn.channelPath", body.cdnChannelPath);
  await setSetting("cdn.organizationName", body.cdnOrganizationName);
  await setSetting("cdn.username", body.cdnUsername);
  if (body.cdnPassword) await setSetting("cdn.password", body.cdnPassword, true);
  await setSetting("collector.intervalSeconds", String(body.collectIntervalSeconds));
  await setSetting("alerts.enabled", String(body.alertsEnabled));
  await setSetting("alerts.cooldownMinutes", String(body.alertCooldownMinutes));
  await setSetting("alerts.minProblemSeconds", String(body.alertMinProblemSeconds));
  await setSetting("alerts.minRecoverySeconds", String(body.alertMinRecoverySeconds));
  await setSetting("alerts.maxPerChannelHour", String(body.alertMaxPerChannelHour));
  await setSetting("alerts.maxPerChannelDay", String(body.alertMaxPerChannelDay));
  await setSetting("alerts.recurringFallsPerHour", String(body.alertRecurringFallsPerHour));
  await setSetting("alerts.recurringFallsPerDay", String(body.alertRecurringFallsPerDay));
  await setSetting("alerts.recurringCooldownHours", String(body.alertRecurringCooldownHours));
  await setSetting("alerts.summaryEnabled", String(body.alertSummaryEnabled));
  await setSetting("alerts.summaryTime1", body.alertSummaryTime1);
  await setSetting("alerts.summaryTime2", body.alertSummaryTime2);
  await setSetting("alerts.summarySendIfEmpty", String(body.alertSummarySendIfEmpty));
  await setSetting("alerts.summaryLimitMode", body.alertSummaryLimitMode);
  await setSetting("alerts.summaryMaxChannels", String(body.alertSummaryMaxChannels));
  await setSetting("alerts.nightlyEnabled", String(body.alertNightlyEnabled));
  await setSetting("alerts.nightlyTime", body.alertNightlyTime);
  await setSetting("alerts.nightlyTopChannels", String(body.alertNightlyTopChannels));
  await setSetting("alerts.nightlyTopVod", String(body.alertNightlyTopVod));
  await setSetting("alerts.sendRecovery", String(body.alertSendRecovery));
  await setSetting("alerts.groupThreshold", String(body.alertGroupThreshold));
  await setSetting("whatsapp.provider", body.whatsappProvider);
  await setSetting("whatsapp.destination", body.whatsappDestination);
  await setSetting("whatsapp.connectionName", body.whatsappConnectionName);
  await setSetting("whatsapp.connectionId", body.whatsappConnectionId);
  if (body.whatsappEvolutionServer) await setSetting("whatsapp.evolutionServer", body.whatsappEvolutionServer);
  if (body.whatsappInstanceName) await setSetting("whatsapp.instanceName", body.whatsappInstanceName);
  if (body.whatsappInstanceToken) await setSetting("whatsapp.instanceToken", body.whatsappInstanceToken, true);
  await setSetting("email.enabled", String(body.emailEnabled));
  await setSetting("email.smtpHost", body.emailSmtpHost || "");
  await setSetting("email.smtpPort", String(body.emailSmtpPort));
  await setSetting("email.smtpSecure", String(body.emailSmtpSecure));
  await setSetting("email.smtpUser", body.emailSmtpUser || "");
  if (body.emailSmtpPass) await setSetting("email.smtpPass", body.emailSmtpPass, true);
  await setSetting("email.from", body.emailFrom || "");
  await setSetting("email.adminNotify", body.emailAdminNotify || "");
  await setSetting("email.bccDefault", body.emailBccDefault || "");
  await setSetting("email.resetTokenMinutes", String(body.emailResetTokenMinutes));
  await setSetting("noc.watchdogMaxDelayMinutes", String(body.nocWatchdogMaxDelayMinutes));
  await setSetting("noc.massOutageThreshold", String(body.nocMassOutageThreshold));
  await setSetting("noc.bitrateDropPercent", String(body.nocBitrateDropPercent));
  await setSetting("noc.bitrateDropMinSeconds", String(body.nocBitrateDropMinSeconds));
  await setSetting("noc.bitrateMinBaselineKbps", String(body.nocBitrateMinBaselineKbps));
  await setSetting("cdn.autoRestart.enabled", String(body.channelRestartEnabled));
  await setSetting("cdn.channelStart.disabled", String(body.channelStartDisabled));
  await setSetting("cdn.autoRestart.time", body.channelRestartTime);
  await setSetting("cdn.autoRestart.timezone", body.channelRestartTimezone);
  await setSetting("cdn.autoRestart.windowMinutes", String(body.channelRestartWindowMinutes));
  res.json({ ok: true });
});

apiRouter.post("/settings/test-whatsapp", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({ destination: z.string().min(8), message: z.string().min(1).default("Teste Monitor CDN TV") }).parse(req.body);
    const response = await sendWhatsAppNotification({
      to: body.destination,
      message: body.message,
      userId: req.user?.id || null,
      type: "admin_alert",
      metadata: { source: "settings.test-whatsapp" }
    });
    if (!response.success) throw new Error(response.error || "Falha ao enviar WhatsApp");
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "whatsapp.test.sent", JSON.stringify({ destination: normalizePhone(body.destination) }), req.ip]);
    res.json({ ok: true, response });
  } catch (error) {
    next(error);
  }
});

apiRouter.post("/settings/test-email", requireAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      destination: z.string().email(),
      subject: z.string().min(1).default("Teste Monitor CDN TV"),
      message: z.string().min(1).default("Teste de envio de e-mail pelo Monitor CDN TV.")
    }).parse(req.body);
    const response = await sendEmailNotification({
      to: body.destination,
      subject: body.subject,
      text: body.message,
      userId: req.user?.id || null,
      type: "admin_alert",
      metadata: { source: "settings.test-email" }
    });
    if (!response.success) throw new Error(response.error || "Falha ao enviar e-mail");
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "email.test.sent", JSON.stringify({ destination: body.destination }), req.ip]);
    res.json({ ok: true, response });
  } catch (error) {
    next(error);
  }
});

function normalizeStreamUrl(value: string) {
  const trimmed = value.trim();
  const url = /^45\.\d+\.\d+\.\d+/i.test(trimmed) ? `http://${trimmed}` : trimmed;
  const parsed = z.string().url().safeParse(url);
  if (!parsed.success) throw new Error("URL M3U/stream invalida");
  return url;
}

const cdnNumericIdSchema = z.string().regex(/^\d+$/, "ID numerico da CDN invalido");

const cdnChannelPowerSchema = z.object({
  action: z.enum(["turn-on", "turn-off"])
});

const streamUpdateSchema = z.object({
  uri: z.string().min(5).max(2000).transform((value) => value.trim()),
  type: z.enum([
    "pulledmpts",
    "pulledsrt",
    "pulledrtmp",
    "pulledrtsp",
    "pulledhls",
    "pulleddash",
    "pulledshoutcast",
    "pushedsrt",
    "pushedmpts"
  ]).optional().or(z.literal("")),
  group: z.string().regex(/^\d{1,2}$/, "Grupo de entrada invalido").default("1")
});

function streamUriAuditSummary(value: string) {
  try {
    const url = new URL(value);
    return {
      protocol: url.protocol.replace(/:$/, ""),
      host: url.host,
      length: value.length
    };
  } catch {
    return { protocol: "unknown", host: "invalid-url", length: value.length };
  }
}

const optionalTimeSchema = z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional().or(z.literal(""));
const recipientSchema = z.object({
  name: z.string().min(1),
  phone: z.string().min(8),
  active: z.boolean().default(true),
  alertIndividual: z.boolean().default(true),
  alertSummary: z.boolean().default(true),
  alertNightly: z.boolean().default(true),
  alertAutomation: z.boolean().default(true),
  quietStart: optionalTimeSchema,
  quietEnd: optionalTimeSchema,
  notes: z.string().optional()
});
const recipientPatchSchema = recipientSchema.partial();

apiRouter.get("/alert-recipients", requireAdmin, async (_req, res) => {
  const recipients = await query(`SELECT id, name, phone, active, alert_individual, alert_summary, alert_nightly,
    alert_automation, quiet_start, quiet_end, notes, created_at FROM alert_recipients ORDER BY active DESC, name`);
  res.json({ recipients: recipients.rows });
});

apiRouter.post("/alert-recipients", requireAdmin, async (req, res) => {
  const body = recipientSchema.parse(req.body);
  const phone = body.phone.replace("@s.whatsapp.net", "").replace(/\D/g, "");
  const recipient = await query(
    `INSERT INTO alert_recipients(name, phone, active, alert_individual, alert_summary, alert_nightly, alert_automation, quiet_start, quiet_end, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (phone) DO UPDATE SET
      name=EXCLUDED.name,
      active=EXCLUDED.active,
      alert_individual=EXCLUDED.alert_individual,
      alert_summary=EXCLUDED.alert_summary,
      alert_nightly=EXCLUDED.alert_nightly,
      alert_automation=EXCLUDED.alert_automation,
      quiet_start=EXCLUDED.quiet_start,
      quiet_end=EXCLUDED.quiet_end,
      notes=EXCLUDED.notes,
      updated_at=now()
     RETURNING id, name, phone, active, alert_individual, alert_summary, alert_nightly, alert_automation, quiet_start, quiet_end, notes`,
    [body.name, phone, body.active, body.alertIndividual, body.alertSummary, body.alertNightly, body.alertAutomation, body.quietStart || null, body.quietEnd || null, body.notes || null]
  );
  res.status(201).json({ recipient: recipient.rows[0] });
});

apiRouter.patch("/alert-recipients/:id", requireAdmin, async (req, res) => {
  const body = recipientPatchSchema.parse(req.body);
  const phone = body.phone ? body.phone.replace("@s.whatsapp.net", "").replace(/\D/g, "") : undefined;
  const recipient = await query(
    `UPDATE alert_recipients SET
      name=coalesce($2, name),
      phone=coalesce($3, phone),
      active=coalesce($4, active),
      alert_individual=coalesce($5, alert_individual),
      alert_summary=coalesce($6, alert_summary),
      alert_nightly=coalesce($7, alert_nightly),
      alert_automation=coalesce($8, alert_automation),
      quiet_start=CASE WHEN $12::boolean THEN $9 ELSE quiet_start END,
      quiet_end=CASE WHEN $13::boolean THEN $10 ELSE quiet_end END,
      notes=CASE WHEN $14::boolean THEN $11 ELSE notes END,
      updated_at=now()
     WHERE id=$1
     RETURNING id, name, phone, active, alert_individual, alert_summary, alert_nightly, alert_automation, quiet_start, quiet_end, notes`,
    [
      req.params.id,
      body.name ?? null,
      phone ?? null,
      body.active ?? null,
      body.alertIndividual ?? null,
      body.alertSummary ?? null,
      body.alertNightly ?? null,
      body.alertAutomation ?? null,
      body.quietStart || null,
      body.quietEnd || null,
      body.notes || null,
      Object.prototype.hasOwnProperty.call(body, "quietStart"),
      Object.prototype.hasOwnProperty.call(body, "quietEnd"),
      Object.prototype.hasOwnProperty.call(body, "notes")
    ]
  );
  if (!recipient.rowCount) return res.status(404).json({ error: "Destinatario nao encontrado" });
  res.json({ recipient: recipient.rows[0] });
});

apiRouter.get("/users", requireAdmin, async (_req, res) => {
  const users = await query(
    `SELECT u.id, u.email, u.name, u.phone, u.role, u.active, u.last_login_at, u.created_at,
      (SELECT count(*)::int FROM validation_codes c WHERE c.user_id=u.id) login_codes,
      (SELECT max(created_at) FROM validation_codes c WHERE c.user_id=u.id) last_code_at
     FROM users u
     ORDER BY u.created_at DESC`
  );
  res.json({ users: users.rows });
});

apiRouter.get("/registration-requests", requireAdmin, async (_req, res) => {
  const requests = await query(
    `SELECT r.*, reviewer.email reviewed_by_email
     FROM user_registration_requests r
     LEFT JOIN users reviewer ON reviewer.id=r.reviewed_by
     ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, r.created_at DESC
     LIMIT 200`
  );
  res.json({ requests: requests.rows });
});

apiRouter.post("/registration-requests/:id/approve", requireAdmin, async (req, res) => {
  const body = z.object({ role: z.enum(["operator", "viewer"]).default("viewer"), notes: z.string().optional(), temporaryPassword: z.string().min(8).optional() }).parse(req.body || {});
  const request = await query<{ id: string; name: string; email: string; phone: string; password_hash: string | null; status: string }>(
    "SELECT id, name, email, phone, password_hash, status FROM user_registration_requests WHERE id=$1",
    [req.params.id]
  );
  const row = request.rows[0];
  if (!row) return res.status(404).json({ error: "Solicitação não encontrada" });
  if (row.status !== "pending") return res.status(409).json({ error: "Solicitação já revisada" });
  const existing = await query("SELECT id FROM users WHERE email=$1 OR phone=$2 LIMIT 1", [row.email, row.phone]);
  if (existing.rowCount) return res.status(409).json({ error: "Já existe usuário com este e-mail ou telefone" });
  const passwordHash = row.password_hash || await bcrypt.hash(body.temporaryPassword || `CdnTV-${crypto.randomBytes(5).toString("base64url")}`, 12);
  const user = await query<{ id: string; email: string; name: string; phone: string; role: string; active: boolean }>(
    "INSERT INTO users(email, name, phone, role, password_hash, active) VALUES ($1,$2,$3,$4,$5,true) RETURNING id, email, name, phone, role, active",
    [row.email, row.name, row.phone, body.role, passwordHash]
  );
  await query(
    "UPDATE user_registration_requests SET status='approved', reviewed_by=$2, reviewed_at=now(), admin_notes=$3, created_user_id=$4, updated_at=now() WHERE id=$1",
    [row.id, req.user?.id || null, body.notes || null, user.rows[0].id]
  );
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "panel.registration.approved", JSON.stringify({ requestId: row.id, userId: user.rows[0].id, role: body.role }), req.ip]);
  res.json({ user: user.rows[0] });
});

apiRouter.post("/registration-requests/:id/reject", requireAdmin, async (req, res) => {
  const body = z.object({ notes: z.string().optional() }).parse(req.body || {});
  const row = await query(
    "UPDATE user_registration_requests SET status='rejected', reviewed_by=$2, reviewed_at=now(), admin_notes=$3, updated_at=now() WHERE id=$1 AND status='pending' RETURNING id",
    [req.params.id, req.user?.id || null, body.notes || null]
  );
  if (!row.rowCount) return res.status(404).json({ error: "Solicitação pendente não encontrada" });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "panel.registration.rejected", JSON.stringify({ requestId: req.params.id }), req.ip]);
  res.json({ ok: true });
});

apiRouter.post("/users", requireAdmin, async (req, res) => {
  const body = z.object({
    email: z.string().email(),
    name: z.string().min(1),
    phone: z.string().min(8),
    role: z.enum(["admin", "operator", "viewer"]),
    password: z.string().min(8),
    active: z.boolean().default(true)
  }).parse(req.body);
  const phone = normalizePhone(body.phone);
  if (phone.length < 8) return res.status(400).json({ error: "Telefone invalido" });
  const hash = await bcrypt.hash(body.password, 12);
  const user = await query(
    "INSERT INTO users(email, name, phone, role, password_hash, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, email, name, phone, role, active",
    [body.email, body.name, phone, body.role, hash, body.active]
  );
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "panel.user.created", JSON.stringify({ userId: user.rows[0].id, role: body.role, active: body.active }), req.ip]);
  res.status(201).json({ user: user.rows[0] });
});

apiRouter.patch("/users/:id", requireAdmin, async (req, res) => {
  const body = z.object({
    email: z.string().email(),
    name: z.string().min(1),
    phone: z.string().min(8),
    role: z.enum(["admin", "operator", "viewer"]),
    active: z.boolean(),
    password: z.string().min(8).optional()
  }).parse(req.body);
  const phone = normalizePhone(body.phone);
  if (phone.length < 8) return res.status(400).json({ error: "Telefone invalido" });
  const params: unknown[] = [req.params.id, body.email, body.name, phone, body.role, body.active];
  let sql = "UPDATE users SET email=$2, name=$3, phone=$4, role=$5, active=$6, updated_at=now()";
  if (body.password) {
    params.push(await bcrypt.hash(body.password, 12));
    sql += `, password_hash=$${params.length}`;
  }
  sql += " WHERE id=$1 RETURNING id, email, name, phone, role, active, last_login_at";
  const user = await query(sql, params);
  if (!user.rowCount) return res.status(404).json({ error: "Usuario nao encontrado" });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "panel.user.updated", JSON.stringify({ userId: req.params.id, role: body.role, active: body.active, passwordChanged: Boolean(body.password) }), req.ip]);
  res.json({ user: user.rows[0] });
});

apiRouter.post("/users/:id/block", requireAdmin, async (req, res) => {
  const userId = String(req.params.id);
  const body = z.object({ active: z.boolean() }).parse(req.body);
  if (req.user?.id === userId && !body.active) return res.status(400).json({ error: "Nao e permitido bloquear o proprio usuario logado" });
  if (!body.active) await ensureNotLastAdmin(userId);
  const user = await query("UPDATE users SET active=$2, updated_at=now() WHERE id=$1 RETURNING id, email, name, phone, role, active", [userId, body.active]);
  if (!user.rowCount) return res.status(404).json({ error: "Usuario nao encontrado" });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
    req.user?.id || null,
    body.active ? "panel.user.unblocked" : "panel.user.blocked",
    JSON.stringify({ userId }),
    req.ip
  ]);
  res.json({ user: user.rows[0] });
});

apiRouter.post("/users/:id/reset-password", requireAdmin, async (req, res) => {
  const body = z.object({ sendWhatsapp: z.boolean().default(false) }).parse(req.body || {});
  const target = await query<{ id: string; name: string; phone: string | null; email: string; active: boolean }>("SELECT id, name, phone, email, active FROM users WHERE id=$1", [req.params.id]);
  const user = target.rows[0];
  if (!user) return res.status(404).json({ error: "Usuario nao encontrado" });
  const temporaryPassword = `CdnTV-${crypto.randomBytes(5).toString("base64url")}`;
  const hash = await bcrypt.hash(temporaryPassword, 12);
  await query("UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1", [user.id, hash]);
  let whatsappSent = false;
  if (body.sendWhatsapp && user.phone) {
    const result = await sendWhatsAppNotification({
      to: user.phone,
      message: `Monitor CDN TV\nSua senha foi redefinida por um administrador.\nEntre em contato com o administrador para receber a senha temporária e troque no primeiro acesso.`,
      userId: user.id,
      type: "security_alert",
      metadata: { source: "panel.user.reset-password", adminUserId: req.user?.id || null }
    }).catch(() => null);
    whatsappSent = Boolean(result?.success);
  }
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [
    req.user?.id || null,
    "panel.user.password_reset",
    JSON.stringify({ userId: user.id, whatsappSent }),
    req.ip
  ]);
  res.json({ temporaryPassword, whatsappSent });
});

apiRouter.post("/users/:id/send-code", requireAdmin, async (req, res) => {
  const target = await query<{ id: string; name: string; email: string; phone: string | null; active: boolean }>("SELECT id, name, email, phone, active FROM users WHERE id=$1", [req.params.id]);
  const user = target.rows[0];
  if (!user) return res.status(404).json({ error: "Usuario nao encontrado" });
  if (!user.active) return res.status(400).json({ error: "Usuario inativo" });
  if (!user.phone) return res.status(400).json({ error: "Usuario sem telefone cadastrado" });
  try {
    await sendValidationCode({
      user,
      purpose: "two_factor_auth",
      channels: ["whatsapp"],
      ip: req.ip || null,
      userAgent: req.get("user-agent") || null
    });
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "panel.user.login_code_sent", JSON.stringify({ userId: user.id, phone: user.phone }), req.ip]);
    res.json({ ok: true, message: "Codigo enviado" });
  } catch (error) {
    throw error;
  }
});

apiRouter.delete("/users/:id", requireAdmin, async (req, res) => {
  const userId = String(req.params.id);
  if (req.user?.id === userId) return res.status(400).json({ error: "Nao e permitido excluir o proprio usuario logado" });
  const target = await query<{ role: string }>("SELECT role FROM users WHERE id=$1", [userId]);
  if (!target.rowCount) return res.status(404).json({ error: "Usuario nao encontrado" });
  if (target.rows[0].role === "admin") await ensureNotLastAdmin(userId);
  const user = await query("DELETE FROM users WHERE id=$1 RETURNING id", [userId]);
  if (!user.rowCount) return res.status(404).json({ error: "Usuario nao encontrado" });
  await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES ($1,$2,$3,$4)", [req.user?.id || null, "panel.user.deleted", JSON.stringify({ userId }), req.ip]);
  res.json({ ok: true });
});

apiRouter.get("/cdn-resources", requireAdmin, async (_req, res, next) => {
  try {
    res.json(await fetchCdnResources());
  } catch (error) {
    next(error);
  }
});

apiRouter.get("/cdn-auth-users", requireAdmin, async (_req, res) => {
  const users = await query("SELECT id, username, package_name, active, notes, created_at FROM cdn_auth_users ORDER BY username");
  res.json({ users: users.rows });
});

apiRouter.post("/cdn-auth-users", requireAdmin, async (req, res) => {
  const body = z.object({
    username: z.string().min(1),
    password: z.string().min(4),
    packageName: z.string().min(1).default("Total"),
    active: z.boolean().default(true),
    notes: z.string().optional()
  }).parse(req.body);
  const hash = await bcrypt.hash(body.password, 12);
  const user = await query(
    `INSERT INTO cdn_auth_users(username, password_hash, package_name, active, notes)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash, package_name=EXCLUDED.package_name, active=EXCLUDED.active, notes=EXCLUDED.notes, updated_at=now()
     RETURNING id, username, package_name, active, notes`,
    [body.username, hash, body.packageName, body.active, body.notes || null]
  );
  res.status(201).json({ user: user.rows[0] });
});

apiRouter.get("/cdn-auth-logs", requireAdmin, async (_req, res) => {
  const logs = await query("SELECT username, ip, method, result_status, package_name, created_at FROM cdn_auth_logs ORDER BY created_at DESC LIMIT 100");
  res.json({ logs: logs.rows });
});

async function ensureNotLastAdmin(userId: string) {
  const admins = await query<{ total: number }>("SELECT count(*)::int total FROM users WHERE role='admin' AND active=true AND id<>$1", [userId]);
  if ((admins.rows[0]?.total ?? 0) < 1) throw new Error("Nao e permitido deixar o painel sem administrador ativo");
}
