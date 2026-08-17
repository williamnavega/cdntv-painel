import { query } from "../db/pool.js";
import { sendWhatsAppNotification } from "./notification.service.js";

export async function evaluateChannelAutomation() {
  const settings = await query<{ key: string; value: string }>("SELECT key,value FROM cdntv_proxy_settings WHERE key LIKE 'channelAuto.%'");
  const map = Object.fromEntries(settings.rows.map((row) => [row.key, row.value]));
  if (map["channelAuto.enabled"] !== "true") return { evaluated: 0, actions: 0 };

  const minSeconds = Number(map["channelAuto.minUnstableMinutes"] || 30) * 60;
  const minOccurrences = Number(map["channelAuto.occurrences"] || 3);
  const mode = map["channelAuto.mode"] === "disable" ? "disable" : map["channelAuto.mode"] === "alert_only" ? "alert_only" : "suggest";
  const candidates = await query<{ id: string; name: string; normalized_status: string; unstable_seconds: number; occurrences: number }>(
    `SELECT c.id, c.name,
      c.normalized_status,
      EXTRACT(EPOCH FROM (now() - c.unstable_since))::int unstable_seconds,
      (SELECT count(*)::int FROM channel_events e WHERE e.channel_id=c.id AND e.to_status IN ('unstable','offline') AND e.occurred_at > now() - interval '24 hours') occurrences
     FROM channels c
     WHERE c.normalized_status IN ('unstable','offline') AND c.unstable_since IS NOT NULL
       AND EXTRACT(EPOCH FROM (now() - c.unstable_since)) >= $1`,
    [minSeconds]
  );
  let actions = 0;
  for (const channel of candidates.rows.filter((item) => item.occurrences >= minOccurrences)) {
    const status = mode === "disable" ? "disabled" : "suggested";
    const reason = `Canal ${channel.normalized_status} por ${Math.floor(channel.unstable_seconds / 60)} min; ocorrencias 24h: ${channel.occurrences}`;
    const inserted = await query(
      `INSERT INTO disabled_channels(channel_id, status, reason, unstable_seconds, occurrences, action_mode)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (channel_id, status) DO NOTHING
       RETURNING id`,
      [channel.id, status, reason, channel.unstable_seconds, channel.occurrences, mode]
    );
    if (inserted.rowCount) {
      actions += 1;
      if (map["channelAuto.notifyBeforeDisable"] !== "false") {
        const recipients = await query<{ phone: string }>("SELECT phone FROM alert_recipients WHERE active=true AND alert_automation=true ORDER BY name");
        for (const recipient of recipients.rows) {
          await sendWhatsAppNotification({
            to: recipient.phone,
            message: `Monitor CDN TV\nCanal: ${channel.name}\nAção: ${status}\nMotivo: ${reason}`,
            type: "generic_alert",
            metadata: { source: "channel-automation.service", channelId: channel.id, actionStatus: status }
          }).catch(() => null);
        }
      }
    }
  }
  return { evaluated: candidates.rowCount, actions };
}
