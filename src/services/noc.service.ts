import { query } from "../db/pool.js";
import { getSettings } from "./settings.service.js";

export async function buildNocOverview() {
  const settings = await getSettings();
  const watchdogMaxDelayMinutes = Number(settings["noc.watchdogMaxDelayMinutes"] || 5);
  const massOutageThreshold = Number(settings["noc.massOutageThreshold"] || 10);
  const bitrateDropPercent = Number(settings["noc.bitrateDropPercent"] || 60);
  const bitrateDropMinSeconds = Number(settings["noc.bitrateDropMinSeconds"] || 120);

  const [lastRun, kpi, massOutage, bitrateAnomalies, bitrateOscillation, sla, activeMaintenance, recentAudit] = await Promise.all([
    query<{ id: number; status: string; started_at: Date; finished_at: Date | null; age_seconds: number | null; error_message: string | null }>(
      `SELECT id, status, started_at, finished_at, error_message,
        EXTRACT(EPOCH FROM (now() - COALESCE(finished_at, started_at)))::int age_seconds
       FROM collection_runs ORDER BY started_at DESC LIMIT 1`
    ),
    query<{ total: number; stable: number; unstable: number; offline: number; muted: number; watched: number }>(
      `SELECT count(*)::int total,
        count(*) FILTER (WHERE c.normalized_status='stable')::int stable,
        count(*) FILTER (WHERE c.normalized_status='unstable')::int unstable,
        count(*) FILTER (WHERE c.normalized_status='offline')::int offline,
        count(*) FILTER (WHERE coalesce(r.muted,false)=true)::int muted,
        count(*) FILTER (WHERE coalesce(r.watch,false)=true)::int watched
       FROM channels c LEFT JOIN channel_alert_rules r ON r.channel_id=c.id`
    ),
    query<{ bucket: Date; falls: number }>(
      `SELECT date_trunc('minute', occurred_at) bucket, count(*)::int falls
       FROM channel_events
       WHERE to_status <> 'stable' AND occurred_at > now() - interval '2 hours'
       GROUP BY 1 HAVING count(*) >= $1
       ORDER BY bucket DESC LIMIT 10`,
      [massOutageThreshold]
    ),
    query<{ channel_id: string; number: number | null; name: string; current_kbps: number; avg_kbps: number; min_kbps: number; drop_percent: number; duration_seconds: number; status: string }>(
      `SELECT e.channel_id, c.number, c.name, e.current_kbps, e.baseline_kbps avg_kbps, e.min_kbps,
        e.drop_percent, EXTRACT(EPOCH FROM (now() - e.started_at))::int duration_seconds, e.status
       FROM channel_bitrate_events e
       JOIN channels c ON c.id=e.channel_id
       WHERE e.status='active'
       ORDER BY e.drop_percent DESC, e.started_at
       LIMIT 25`
    ),
    query<{ channel_id: string; number: number | null; name: string; avg_kbps: number; min_kbps: number; max_kbps: number; variation_percent: number; samples: number; severity: string }>(
      `WITH stats AS (
        SELECT s.channel_id,
          avg(s.bitrate_kbps)::int avg_kbps,
          min(s.bitrate_kbps)::int min_kbps,
          max(s.bitrate_kbps)::int max_kbps,
          count(*)::int samples,
          CASE WHEN avg(s.bitrate_kbps) > 0
            THEN round((stddev_pop(s.bitrate_kbps)::numeric / avg(s.bitrate_kbps)) * 100)::int
            ELSE 0
          END variation_percent
        FROM channel_samples s
        JOIN channels c ON c.id=s.channel_id
        LEFT JOIN disabled_channels d ON d.channel_id=c.id AND d.status='disabled'
        WHERE s.collected_at > now() - interval '2 hours'
          AND s.normalized_status='stable'
          AND s.bitrate_kbps IS NOT NULL
          AND s.bitrate_kbps > 0
          AND c.normalized_status NOT IN ('offline','disabled')
          AND d.channel_id IS NULL
        GROUP BY s.channel_id
        HAVING count(*) >= 5 AND avg(s.bitrate_kbps) >= 300
      )
      SELECT c.id channel_id, c.number, c.name, stats.avg_kbps, stats.min_kbps, stats.max_kbps, stats.variation_percent, stats.samples,
        CASE
          WHEN stats.variation_percent >= 50 THEN 'Alta'
          WHEN stats.variation_percent >= 25 THEN 'Média'
          ELSE 'Baixa'
        END severity
      FROM stats
      JOIN channels c ON c.id=stats.channel_id
      WHERE stats.variation_percent >= 10
      ORDER BY stats.variation_percent DESC, c.name
      LIMIT 30`
    ),
    channelReliabilitySql("24 hours", 20),
    query(
      `SELECT m.*, c.name channel_name
       FROM maintenance_windows m
       LEFT JOIN channels c ON c.id=m.channel_id
       WHERE m.active=true AND now() BETWEEN m.starts_at AND m.ends_at
       ORDER BY m.ends_at`
    ),
    query(
      `SELECT action, metadata, created_at
       FROM audit_logs
       WHERE action ILIKE 'channel.%' OR action ILIKE 'alerts.%' OR action ILIKE 'm3u.%' OR action ILIKE 'panel.registration.%'
       ORDER BY created_at DESC LIMIT 20`
    )
  ]);

  const last = lastRun.rows[0] || null;
  const watchdogHealthy = Boolean(last && last.status === "success" && (last.age_seconds ?? 999999) <= watchdogMaxDelayMinutes * 60);
  const status = operationStatus({
    watchdogHealthy,
    massOutages: massOutage.rows.length,
    bitrateAnomalies: bitrateAnomalies.rows.length,
    unstable: kpi.rows[0]?.unstable || 0,
    offline: kpi.rows[0]?.offline || 0
  });

  return {
    status,
    watchdog: {
      healthy: watchdogHealthy,
      maxDelayMinutes: watchdogMaxDelayMinutes,
      lastRun: last
    },
    kpi: kpi.rows[0],
    massOutage: {
      threshold: massOutageThreshold,
      events: massOutage.rows
    },
    bitrateAnomalies: {
      thresholdPercent: bitrateDropPercent,
      minSeconds: bitrateDropMinSeconds,
      channels: bitrateAnomalies.rows
    },
    bitrateOscillation: {
      period: "2 horas",
      minSamples: 5,
      thresholds: { low: 10, medium: 25, high: 50 },
      summary: ["Alta", "Média", "Baixa"].map((severity) => ({
        severity,
        total: bitrateOscillation.rows.filter((row) => row.severity === severity).length
      })),
      channels: bitrateOscillation.rows
    },
    reliability: sla.rows,
    activeMaintenance: activeMaintenance.rows,
    recentAudit: recentAudit.rows
  };
}

export async function channelReliabilitySql(period: string, limit: number) {
  return query<{
    channel_id: string;
    number: number | null;
    name: string;
    normalized_status: string;
    falls: number;
    downtime_seconds: number;
    uptime_percent: number;
    mttr_seconds: number;
    mtbf_seconds: number;
  }>(
    `WITH params AS (
      SELECT now() - ($1::text)::interval AS start_at, now() AS end_at
    ), problem_events AS (
      SELECT c.id channel_id, c.number, c.name, c.normalized_status,
        GREATEST(e.occurred_at, p.start_at) started_at,
        LEAST(COALESCE((
          SELECT e2.occurred_at FROM channel_events e2
          WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable'
          ORDER BY e2.occurred_at LIMIT 1
        ), p.end_at), p.end_at) ended_at
      FROM channel_events e
      JOIN channels c ON c.id=e.channel_id
      CROSS JOIN params p
      WHERE e.to_status <> 'stable'
        AND e.occurred_at < p.end_at
        AND COALESCE((
          SELECT e2.occurred_at FROM channel_events e2
          WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable'
          ORDER BY e2.occurred_at LIMIT 1
        ), p.end_at) > p.start_at
    ), stats AS (
      SELECT c.id channel_id, c.number, c.name, c.normalized_status,
        count(pe.channel_id)::int falls,
        COALESCE(sum(EXTRACT(EPOCH FROM (pe.ended_at - pe.started_at)))::int,0) downtime_seconds,
        COALESCE(avg(EXTRACT(EPOCH FROM (pe.ended_at - pe.started_at)))::int,0) mttr_seconds,
        COALESCE((EXTRACT(EPOCH FROM (($2::text)::interval)) / NULLIF(count(pe.channel_id),0))::int,0) mtbf_seconds
      FROM channels c
      LEFT JOIN problem_events pe ON pe.channel_id=c.id
      LEFT JOIN disabled_channels d ON d.channel_id=c.id AND d.status='disabled'
      WHERE c.normalized_status NOT IN ('offline','disabled')
        AND d.channel_id IS NULL
      GROUP BY c.id, c.number, c.name, c.normalized_status
    )
    SELECT *,
      greatest(0, round((1 - (downtime_seconds::numeric / EXTRACT(EPOCH FROM (($2::text)::interval)))) * 100, 3))::float uptime_percent
    FROM stats
    WHERE falls > 0 OR normalized_status <> 'stable'
    ORDER BY uptime_percent ASC, downtime_seconds DESC, falls DESC, name
    LIMIT $3`,
    [period, period, limit]
  );
}

function operationStatus(input: { watchdogHealthy: boolean; massOutages: number; bitrateAnomalies: number; unstable: number; offline: number }) {
  if (!input.watchdogHealthy || input.massOutages > 0 || input.offline >= 10) return "critical";
  if (input.offline > 0 || input.unstable >= 3 || input.bitrateAnomalies >= 5) return "attention";
  if (input.unstable > 0 || input.bitrateAnomalies > 0) return "degraded";
  return "healthy";
}
