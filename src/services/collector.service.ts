import { pool, query } from "../db/pool.js";
import { logger } from "../utils/logger.js";
import { fetchChannelPage } from "./cdn-client.service.js";
import { parseChannelHtml, parseChannelsFromMetrics } from "./cdn-parser.service.js";
import { processPendingStatusAlerts, sendStatusAlert } from "./alert.service.js";
import { evaluateChannelAutomation } from "./channel-automation.service.js";
import { evaluateBitrateDegradation } from "./bitrate-monitor.service.js";
import { recordChannelAudienceSnapshot } from "./cdn-viewers.service.js";

export async function runCollection() {
  const started = await query<{ id: number }>("INSERT INTO collection_runs(status) VALUES ('running') RETURNING id");
  const runId = started.rows[0].id;
  const collectedAt = new Date();

  try {
    const { html, baseUrl, metrics } = await fetchChannelPage();
    const channels = metrics ? parseChannelsFromMetrics(html, metrics, baseUrl) : parseChannelHtml(html, baseUrl);
    const client = await pool.connect();
    const alertQueue: Array<{ channelId: string; eventId: number; channelName: string; toStatus: "stable" | "unstable" | "offline" | "unknown"; occurredAt: Date }> = [];

    try {
      await client.query("BEGIN");
      for (const channel of channels) {
        const existing = await client.query<{ id: string; normalized_status: string; unstable_since: Date | null }>(
          "SELECT id, normalized_status, unstable_since FROM channels WHERE external_id = $1 FOR UPDATE",
          [channel.externalId]
        );

        let channelId: string;
        let changed = false;
        let fromStatus: string | null = null;
        const unstableSince = channel.normalizedStatus === "stable" || channel.normalizedStatus === "disabled" ? null : collectedAt;

        if (!existing.rowCount) {
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO channels(external_id, number, name, content_type, current_status, normalized_status, bitrate_kbps, runtime, logo_url, last_seen_at, last_changed_at, unstable_since)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11) RETURNING id`,
            [channel.externalId, channel.number, channel.name, channel.contentType, channel.rawStatus, channel.normalizedStatus, channel.bitrateKbps, channel.runtime, channel.logoUrl, collectedAt, unstableSince]
          );
          channelId = inserted.rows[0].id;
          changed = true;
        } else {
          const current = existing.rows[0];
          channelId = current.id;
          changed = current.normalized_status !== channel.normalizedStatus;
          fromStatus = current.normalized_status;
          const nextUnstableSince = channel.normalizedStatus === "stable" || channel.normalizedStatus === "disabled" ? null : (changed ? collectedAt : current.unstable_since);
          await client.query(
            `UPDATE channels SET number=$2, name=$3, content_type=$4, current_status=$5, normalized_status=$6, bitrate_kbps=$7, runtime=$8,
             logo_url=$9, last_seen_at=$10, last_changed_at=CASE WHEN $11 THEN $10 ELSE last_changed_at END, unstable_since=$12, updated_at=now()
             WHERE id=$1`,
            [channelId, channel.number, channel.name, channel.contentType, channel.rawStatus, channel.normalizedStatus, channel.bitrateKbps, channel.runtime, channel.logoUrl, collectedAt, changed, nextUnstableSince]
          );
        }

        await client.query(
          "INSERT INTO channel_samples(channel_id, collected_at, normalized_status, raw_status, bitrate_kbps, runtime) VALUES ($1,$2,$3,$4,$5,$6)",
          [channelId, collectedAt, channel.normalizedStatus, channel.rawStatus, channel.bitrateKbps, channel.runtime]
        );

        if (changed) {
          const event = await client.query<{ id: number; occurred_at: Date }>(
            "INSERT INTO channel_events(channel_id, from_status, to_status, occurred_at, alert_required) VALUES ($1,$2,$3,$4,$5) RETURNING id, occurred_at",
            [channelId, fromStatus, channel.normalizedStatus, collectedAt, fromStatus !== null]
          );
          if (fromStatus !== null && (channel.normalizedStatus === "stable" || channel.normalizedStatus === "unstable" || channel.normalizedStatus === "offline")) {
            alertQueue.push({ channelId, eventId: event.rows[0].id, channelName: channel.name, toStatus: channel.normalizedStatus, occurredAt: event.rows[0].occurred_at });
          }
        }
      }

      await client.query(
        `UPDATE collection_runs SET status='success', finished_at=now(), total_channels=$2, stable_channels=$3, unstable_channels=$4, offline_channels=$5 WHERE id=$1`,
        [
          runId,
          channels.length,
          channels.filter((item) => item.normalizedStatus === "stable").length,
          channels.filter((item) => item.normalizedStatus === "unstable").length,
          channels.filter((item) => item.normalizedStatus === "offline").length
        ]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    for (const alert of alertQueue) await sendStatusAlert(alert);
    const audience = await recordChannelAudienceSnapshot().catch((error) => {
      logger.warn({ err: error instanceof Error ? error.message : String(error) }, "amostra de audiencia indisponivel");
      return { inserted: 0, total: 0, source: "indisponivel" };
    });
    const bitrateDegradation = await evaluateBitrateDegradation(collectedAt);
    const pendingAlerts = await processPendingStatusAlerts();
    const automation = await evaluateChannelAutomation();
    logger.info({ runId, channels: channels.length, alerts: alertQueue.length, audience, pendingAlerts, bitrateDegradation, automation }, "coleta CDN concluida");
    return { runId, channels: channels.length, alerts: alertQueue.length, audience, pendingAlerts, bitrateDegradation };
  } catch (error) {
    const message = error instanceof Error ? error.message : "erro desconhecido";
    await query("UPDATE collection_runs SET status='failed', finished_at=now(), error_message=$2 WHERE id=$1", [runId, message]);
    logger.error({ runId, err: message }, "coleta CDN falhou");
    throw error;
  }
}
