import { query } from "../db/pool.js";
import { getSettings } from "./settings.service.js";

export type BitrateEvaluation = {
  thresholdPercent: number;
  minSeconds: number;
  minBaselineKbps: number;
  active: number;
  recovered: number;
  readyToAlert: Array<{
    id: number;
    channel_id: string;
    name: string;
    number: number | null;
    started_at: Date;
    baseline_kbps: number;
    current_kbps: number;
    min_kbps: number;
    drop_percent: number;
    duration_seconds: number;
  }>;
};

export async function evaluateBitrateDegradation(collectedAt: Date): Promise<BitrateEvaluation> {
  const settings = await getSettings(["noc.bitrateDropPercent", "noc.bitrateDropMinSeconds", "noc.bitrateMinBaselineKbps"]);
  const thresholdPercent = clampInt(settings["noc.bitrateDropPercent"], 60, 10, 95);
  const minSeconds = clampInt(settings["noc.bitrateDropMinSeconds"], 120, 0, 3600);
  const minBaselineKbps = clampInt(settings["noc.bitrateMinBaselineKbps"], 300, 1, 1000000);

  const candidates = await query<{
    channel_id: string;
    baseline_kbps: number;
    current_kbps: number;
    drop_percent: number;
  }>(
    `WITH current_sample AS (
      SELECT s.channel_id, s.bitrate_kbps current_kbps
      FROM channel_samples s
      JOIN channels c ON c.id=s.channel_id
      WHERE s.collected_at=$1
        AND s.bitrate_kbps IS NOT NULL
        AND c.normalized_status='stable'
    ), baseline AS (
      SELECT s.channel_id, avg(s.bitrate_kbps)::int baseline_kbps
      FROM channel_samples s
      WHERE s.collected_at >= $1::timestamptz - interval '24 hours'
        AND s.collected_at < $1::timestamptz - interval '20 minutes'
        AND s.normalized_status='stable'
        AND s.bitrate_kbps IS NOT NULL
        AND s.bitrate_kbps >= $3
      GROUP BY s.channel_id
    )
    SELECT current_sample.channel_id, baseline.baseline_kbps, current_sample.current_kbps,
      round(((baseline.baseline_kbps - current_sample.current_kbps)::numeric / baseline.baseline_kbps) * 100)::int drop_percent
    FROM current_sample
    JOIN baseline ON baseline.channel_id=current_sample.channel_id
    WHERE baseline.baseline_kbps >= $3
      AND current_sample.current_kbps < baseline.baseline_kbps * ((100 - $2)::numeric / 100)`,
    [collectedAt, thresholdPercent, minBaselineKbps]
  );

  const candidateIds = candidates.rows.map((row) => row.channel_id);
  let active = 0;
  for (const item of candidates.rows) {
    await query(
      `INSERT INTO channel_bitrate_events(channel_id, started_at, baseline_kbps, current_kbps, min_kbps, drop_percent)
       VALUES ($1,$2,$3,$4,$4,$5)
       ON CONFLICT (channel_id) WHERE status='active'
       DO UPDATE SET
        baseline_kbps=GREATEST(channel_bitrate_events.baseline_kbps, EXCLUDED.baseline_kbps),
        current_kbps=EXCLUDED.current_kbps,
        min_kbps=LEAST(channel_bitrate_events.min_kbps, EXCLUDED.current_kbps),
        drop_percent=GREATEST(channel_bitrate_events.drop_percent, EXCLUDED.drop_percent),
        updated_at=now()`,
      [item.channel_id, collectedAt, item.baseline_kbps, item.current_kbps, item.drop_percent]
    );
    active += 1;
  }

  const recovered = await query<{ id: number }>(
    `UPDATE channel_bitrate_events
     SET status='recovered', recovered_at=$2, updated_at=now()
     WHERE status='active'
       AND ($1::uuid[] IS NULL OR NOT (channel_id=ANY($1::uuid[])))
     RETURNING id`,
    [candidateIds.length ? candidateIds : null, collectedAt]
  );

  const ready = await query<BitrateEvaluation["readyToAlert"][number]>(
    `SELECT e.id, e.channel_id, c.name, c.number, e.started_at, e.baseline_kbps, e.current_kbps, e.min_kbps, e.drop_percent,
      EXTRACT(EPOCH FROM ($2::timestamptz - e.started_at))::int duration_seconds
     FROM channel_bitrate_events e
     JOIN channels c ON c.id=e.channel_id
     WHERE e.status='active'
       AND e.alert_sent_at IS NULL
       AND $2::timestamptz - e.started_at >= ($1::int || ' seconds')::interval
     ORDER BY e.drop_percent DESC, e.started_at
     LIMIT 25`,
    [minSeconds, collectedAt]
  );

  return {
    thresholdPercent,
    minSeconds,
    minBaselineKbps,
    active,
    recovered: recovered.rowCount || 0,
    readyToAlert: ready.rows
  };
}

function clampInt(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}
