import { env } from "../env.js";
import { query } from "../db/pool.js";
import { getSettings } from "./settings.service.js";
import { sendWhatsAppNotification } from "./notification.service.js";
import { fetchNightlyAudienceData } from "./cdn-viewers.service.js";
import type { NormalizedStatus } from "./cdn-parser.service.js";

export async function sendStatusAlert(input: {
  channelId: string;
  eventId: number;
  channelName: string;
  toStatus: NormalizedStatus;
  occurredAt: Date;
}) {
  const settings = await getSettings();
  const rules = await alertRules(input.channelId, settings);
  const enabled = (settings["alerts.enabled"] ?? String(env.ALERTS_ENABLED)) === "true";
  const provider = settings["whatsapp.provider"] ?? env.WHATSAPP_PROVIDER;
  const context = await getAlertContext(input.channelId, input.eventId, input.toStatus, input.occurredAt);

  if (await isUnderMaintenance(input.channelId)) {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "janela de manutencao ativa");
    return;
  }
  if (rules.muted) {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "canal silenciado");
    return;
  }
  if (!enabled || provider === "disabled") {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "alertas desativados");
    return;
  }

  if (input.toStatus !== "stable" && context.currentStatus === input.toStatus && context.problemSeconds < rules.minProblemSeconds) {
    return;
  }
  if (input.toStatus === "stable" && !(await hadPreviousOutageAlert(input.channelId, input.occurredAt))) {
    const reason = context.outageSeconds < rules.minProblemSeconds ? "queda abaixo do tempo minimo" : "recuperacao sem alerta de queda enviado";
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", reason);
    return;
  }
  if (input.toStatus === "stable" && (settings["alerts.sendRecovery"] ?? "true") !== "true") {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "recuperacao desativada");
    return;
  }
  if (input.toStatus === "stable" && context.outageSeconds < rules.minRecoverySeconds) {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "recuperacao abaixo do tempo minimo");
    return;
  }

  const recent = input.toStatus === "stable" ? { rowCount: 0 } : await query(
    "SELECT id FROM alert_deliveries WHERE channel_id = $1 AND status IN ('sent', 'failed') AND COALESCE(reason,'') NOT IN ('resumo agrupado','recorrencia instavel','alerta agrupado') AND sent_at > now() - ($2::text || ' minutes')::interval LIMIT 1",
    [input.channelId, rules.cooldownMinutes]
  );
  if (recent.rowCount) {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "cooldown ativo");
    return;
  }

  const hourly = await query<{ total: number }>(
    "SELECT count(*)::int total FROM alert_deliveries WHERE channel_id=$1 AND status='sent' AND COALESCE(reason,'') NOT IN ('resumo agrupado','recorrencia instavel','alerta agrupado') AND sent_at > now() - interval '1 hour'",
    [input.channelId]
  );
  if (input.toStatus !== "stable" && (hourly.rows[0]?.total ?? 0) >= rules.maxPerHour) {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "limite de alertas por hora atingido");
    return;
  }
  const daily = await query<{ total: number }>(
    "SELECT count(*)::int total FROM alert_deliveries WHERE channel_id=$1 AND status='sent' AND COALESCE(reason,'') NOT IN ('resumo agrupado','recorrencia instavel','alerta agrupado') AND sent_at::date = CURRENT_DATE",
    [input.channelId]
  );
  if (input.toStatus !== "stable" && (daily.rows[0]?.total ?? 0) >= rules.maxPerDay) {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "limite diario de alertas atingido");
    return;
  }

  const message = buildMessage(input.channelName, input.toStatus, input.occurredAt, context);
  const recipients = await activeRecipients(settings["whatsapp.destination"] ?? env.WHATSAPP_DESTINATION, "individual");
  if (!recipients.length) {
    await registerDelivery(input.channelId, input.eventId, "skipped", provider, "-", "nenhum destinatario ativo");
    return;
  }

  for (const destination of recipients) {
    try {
      const response = await sendAlertWhatsapp(destination, message, "status_alert");
      await registerDelivery(input.channelId, input.eventId, "sent", provider, destination, null, response);
    } catch (error) {
      await registerDelivery(input.channelId, input.eventId, "failed", provider, destination, error instanceof Error ? error.message : "erro desconhecido");
    }
  }
}

export async function processPendingStatusAlerts() {
  const settings = await getSettings();
  const enabled = (settings["alerts.enabled"] ?? String(env.ALERTS_ENABLED)) === "true";
  const provider = settings["whatsapp.provider"] ?? env.WHATSAPP_PROVIDER;
  if (!enabled || provider === "disabled") return { evaluated: 0, sent: 0 };
  const pending = await query<{
    channel_id: string;
    event_id: number;
    channel_name: string;
    to_status: NormalizedStatus;
    occurred_at: Date;
  }>(
    `SELECT c.id channel_id, e.id event_id, c.name channel_name, e.to_status, e.occurred_at
     FROM channel_events e
     JOIN channels c ON c.id=e.channel_id
     WHERE e.alert_required=true
       AND e.to_status IN ('unstable','offline')
       AND c.normalized_status=e.to_status
       AND NOT EXISTS (
         SELECT 1 FROM alert_deliveries d
         WHERE d.event_id=e.id AND d.status IN ('sent','failed')
       )
     ORDER BY e.occurred_at
     LIMIT 50`
  );
  let sent = 0;
  const grouped = { grouped: false, sentEvents: 0, evaluated: pending.rows.length, skipped: "listas agrupadas somente nos horarios programados" };

  for (const item of pending.rows) {
    const before = await query<{ total: number }>("SELECT count(*)::int total FROM alert_deliveries WHERE event_id=$1 AND status='sent'", [item.event_id]);
    await sendStatusAlert({
      channelId: item.channel_id,
      eventId: item.event_id,
      channelName: item.channel_name,
      toStatus: item.to_status,
      occurredAt: item.occurred_at
    });
    const after = await query<{ total: number }>("SELECT count(*)::int total FROM alert_deliveries WHERE event_id=$1 AND status='sent'", [item.event_id]);
    if ((after.rows[0]?.total ?? 0) > (before.rows[0]?.total ?? 0)) sent += 1;
  }
  const recurring = { evaluated: 0, sent: 0, skipped: "substituido pelo resumo agrupado programado" };
  const summary = await processSummaryAlert(settings);
  const nightly = await processNightlyAudienceReport(settings);
  return { evaluated: pending.rowCount, sent, grouped, recurring, summary, nightly };
}

function buildMessage(channelName: string, status: NormalizedStatus, date: Date, context: AlertContext) {
  const when = formatDate(date);
  if (status === "stable") {
    return `✅ CDN TV Normalizado\nCanal: ${channelName}\nStatus: RECUPERADO\nTempo fora: ${formatDuration(context.outageSeconds)}\nCaiu às: ${context.downAt ? formatDate(context.downAt) : "-"}\nVoltou às: ${when}\nQuedas hoje: ${context.fallsToday}\nQuedas na semana: ${context.fallsWeek}\nCriticidade: ${context.severity}\nOrigem: Monitor CDN TV`;
  }
  return `⚠️ Canal instável CDN TV\n\nCanal: ${channelName}\nStatus: ${status === "unstable" ? "Unstable" : "Offline"}\nRuim há: ${formatDuration(context.problemSeconds)}\nQuedas hoje: ${context.fallsToday}\nTempo total fora hoje: ${formatDuration(context.downtimeToday)}\nCriticidade: ${context.severity}\n\nPróximo alerta individual deste canal só será enviado após o período de cooldown.`;
}

type AlertContext = {
  currentStatus: NormalizedStatus;
  downAt: Date | null;
  problemSeconds: number;
  outageSeconds: number;
  fallsToday: number;
  fallsWeek: number;
  downtimeToday: number;
  severity: string;
};

async function getAlertContext(channelId: string, eventId: number, status: NormalizedStatus, occurredAt: Date): Promise<AlertContext> {
  const [channel, falls, fallsWeek, downtime, previousDown] = await Promise.all([
    query<{ normalized_status: NormalizedStatus; unstable_since: Date | null }>("SELECT normalized_status, unstable_since FROM channels WHERE id=$1", [channelId]),
    query<{ total: number }>(
      "SELECT count(*)::int total FROM channel_events WHERE channel_id=$1 AND to_status <> 'stable' AND occurred_at::date = CURRENT_DATE",
      [channelId]
    ),
    query<{ total: number }>(
      "SELECT count(*)::int total FROM channel_events WHERE channel_id=$1 AND to_status <> 'stable' AND occurred_at > now() - interval '7 days'",
      [channelId]
    ),
    query<{ total: number }>(
      `SELECT coalesce(sum(EXTRACT(EPOCH FROM (
        coalesce((SELECT e2.occurred_at FROM channel_events e2 WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable' ORDER BY e2.occurred_at LIMIT 1), now()) - e.occurred_at
      )))::int,0) total
      FROM channel_events e WHERE e.channel_id=$1 AND e.to_status <> 'stable' AND e.occurred_at::date = CURRENT_DATE`,
      [channelId]
    ),
    query<{ occurred_at: Date }>(
      "SELECT occurred_at FROM channel_events WHERE channel_id=$1 AND id<>$2 AND to_status <> 'stable' AND occurred_at <= $3 ORDER BY occurred_at DESC LIMIT 1",
      [channelId, eventId, occurredAt]
    )
  ]);
  const current = channel.rows[0];
  const downAt = status === "stable" ? (previousDown.rows[0]?.occurred_at ?? null) : occurredAt;
  const problemStart = status === "stable" ? downAt : (current?.unstable_since ?? occurredAt);
  const end = status === "stable" ? occurredAt : new Date();
  const seconds = problemStart ? Math.max(0, Math.floor((end.getTime() - new Date(problemStart).getTime()) / 1000)) : 0;
  return {
    currentStatus: current?.normalized_status ?? status,
    downAt: downAt ? new Date(downAt) : null,
    problemSeconds: seconds,
    outageSeconds: seconds,
    fallsToday: falls.rows[0]?.total ?? 0,
    fallsWeek: fallsWeek.rows[0]?.total ?? 0,
    downtimeToday: downtime.rows[0]?.total ?? 0,
    severity: severity(falls.rows[0]?.total ?? 0, downtime.rows[0]?.total ?? 0, current?.normalized_status ?? status)
  };
}

async function processRecurringAlerts(settings: Record<string, string>) {
  const provider = settings["whatsapp.provider"] ?? env.WHATSAPP_PROVIDER;
  const fallsPerHour = Number(settings["alerts.recurringFallsPerHour"] ?? 3);
  const fallsPerDay = Number(settings["alerts.recurringFallsPerDay"] ?? 5);
  const cooldownHours = Number(settings["alerts.recurringCooldownHours"] ?? 6);
  const recentBatch = await query(
    "SELECT id FROM audit_logs WHERE action='alerts.recurring.sent' AND created_at > now() - ($1::text || ' hours')::interval LIMIT 1",
    [cooldownHours]
  );
  if (recentBatch.rowCount) return { evaluated: 0, sent: 0, skipped: "cooldown global recorrente" };
  const candidates = await query<{
    channel_id: string;
    name: string;
    normalized_status: NormalizedStatus;
    falls_hour: number;
    falls_today: number;
    downtime_today: number;
    last_fall: Date;
  }>(
    `WITH stats AS (
      SELECT c.id channel_id, c.name, c.normalized_status,
        count(e.id) FILTER (WHERE e.occurred_at > now() - interval '1 hour')::int falls_hour,
        count(e.id) FILTER (WHERE e.occurred_at::date = CURRENT_DATE)::int falls_today,
        coalesce(sum(EXTRACT(EPOCH FROM (
          coalesce((SELECT e2.occurred_at FROM channel_events e2 WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable' ORDER BY e2.occurred_at LIMIT 1), now()) - e.occurred_at
        ))) FILTER (WHERE e.occurred_at::date = CURRENT_DATE),0)::int downtime_today,
        max(e.occurred_at) last_fall
      FROM channels c
      JOIN channel_events e ON e.channel_id=c.id AND e.to_status <> 'stable' AND e.occurred_at > now() - interval '24 hours'
      LEFT JOIN channel_alert_rules r ON r.channel_id=c.id
      WHERE coalesce(r.muted,false)=false
      GROUP BY c.id, c.name, c.normalized_status
    )
    SELECT * FROM stats
    WHERE (falls_hour >= $1 OR falls_today >= $2)
      AND NOT EXISTS (
        SELECT 1 FROM alert_deliveries d
        WHERE d.channel_id=stats.channel_id AND d.reason='recorrencia instavel' AND d.status='sent'
          AND d.sent_at > now() - ($3::text || ' hours')::interval
      )
    ORDER BY falls_today DESC, downtime_today DESC
    LIMIT 5`,
    [fallsPerHour, fallsPerDay, cooldownHours]
  );
  if (!candidates.rowCount) return { evaluated: 0, sent: 0 };

  const list = candidates.rows
    .map((item, index) => `${index + 1}. ${item.name}\n   Quedas hoje: ${item.falls_today} | Fora: ${formatDuration(item.downtime_today)} | Última: ${formatDate(item.last_fall)} | Status: ${item.normalized_status} | ${severity(item.falls_today, item.downtime_today, item.normalized_status)}`)
    .join("\n");
  const message = `⚠️ Atenção: canais instáveis recorrentes\n\n${list}\n\nRecomendação:\nVerificar origem/CDN, pois estes canais apresentaram várias oscilações hoje.`;
  let sent = 0;
  for (const destination of await activeRecipients(settings["whatsapp.destination"] ?? env.WHATSAPP_DESTINATION, "individual")) {
    try {
      const response = await sendAlertWhatsapp(destination, message, "recurring_alert");
      for (const item of candidates.rows) await registerDelivery(item.channel_id, 0, "sent", provider, destination, "recorrencia instavel", response);
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES (NULL,$1,$2,NULL)", [
        "alerts.recurring.sent",
        JSON.stringify({ destination, total: candidates.rowCount, cooldownHours, channels: candidates.rows.map((item) => item.name), response })
      ]);
      sent += candidates.rowCount;
    } catch (error) {
      for (const item of candidates.rows) await registerDelivery(item.channel_id, 0, "failed", provider, destination, error instanceof Error ? error.message : "erro desconhecido");
    }
  }
  return { evaluated: candidates.rowCount, sent };
}

async function sendGroupedProblemAlerts(
  rows: Array<{
    channel_id: string;
    event_id: number;
    channel_name: string;
    to_status: NormalizedStatus;
    occurred_at: Date;
  }>,
  settings: Record<string, string>,
  threshold: number
) {
  const provider = settings["whatsapp.provider"] ?? env.WHATSAPP_PROVIDER;
  const candidates: Array<{
    channelId: string;
    eventId: number;
    name: string;
    status: NormalizedStatus;
    context: AlertContext;
  }> = [];

  for (const item of rows) {
    const rules = await alertRules(item.channel_id, settings);
    const context = await getAlertContext(item.channel_id, item.event_id, item.to_status, item.occurred_at);
    if (rules.muted) {
      await registerDelivery(item.channel_id, item.event_id, "skipped", provider, "-", "canal silenciado");
      continue;
    }
    if (context.currentStatus !== item.to_status || context.problemSeconds < rules.minProblemSeconds) continue;
    const recent = await query(
      "SELECT id FROM alert_deliveries WHERE channel_id = $1 AND status IN ('sent', 'failed') AND sent_at > now() - ($2::text || ' minutes')::interval LIMIT 1",
      [item.channel_id, rules.cooldownMinutes]
    );
    if (recent.rowCount) {
      await registerDelivery(item.channel_id, item.event_id, "skipped", provider, "-", "cooldown ativo");
      continue;
    }
    const hourly = await query<{ total: number }>(
      "SELECT count(*)::int total FROM alert_deliveries WHERE channel_id=$1 AND status='sent' AND sent_at > now() - interval '1 hour'",
      [item.channel_id]
    );
    if ((hourly.rows[0]?.total ?? 0) >= rules.maxPerHour) {
      await registerDelivery(item.channel_id, item.event_id, "skipped", provider, "-", "limite de alertas por hora atingido");
      continue;
    }
    const daily = await query<{ total: number }>(
      "SELECT count(*)::int total FROM alert_deliveries WHERE channel_id=$1 AND status='sent' AND sent_at::date = CURRENT_DATE",
      [item.channel_id]
    );
    if ((daily.rows[0]?.total ?? 0) >= rules.maxPerDay) {
      await registerDelivery(item.channel_id, item.event_id, "skipped", provider, "-", "limite diario de alertas atingido");
      continue;
    }
    candidates.push({ channelId: item.channel_id, eventId: item.event_id, name: item.channel_name, status: item.to_status, context });
  }

  if (candidates.length < threshold) return { grouped: false, sentEvents: 0, evaluated: candidates.length };
  const recipients = await activeRecipients(settings["whatsapp.destination"] ?? env.WHATSAPP_DESTINATION, "individual");
  if (!recipients.length) {
    for (const item of candidates) await registerDelivery(item.channelId, item.eventId, "skipped", provider, "-", "nenhum destinatario ativo");
    return { grouped: true, sentEvents: 0, evaluated: candidates.length };
  }

  const list = candidates
    .slice(0, 12)
    .map((item) => `- ${item.name}: ${item.status}, ruim há ${formatDuration(item.context.problemSeconds)}, quedas hoje ${item.context.fallsToday}, ${item.context.severity}`)
    .join("\n");
  const message = `🚨 Alerta agrupado CDN TV\n\n${candidates.length} canais ficaram instáveis/offline acima do tempo mínimo.\n\n${list}${candidates.length > 12 ? `\n...mais ${candidates.length - 12} canais` : ""}\n\nOrigem: Monitor CDN TV`;

  let sentEvents = 0;
  for (const destination of recipients) {
    try {
      const response = await sendAlertWhatsapp(destination, message, "grouped_alert");
      for (const item of candidates) await registerDelivery(item.channelId, item.eventId, "sent", provider, destination, "alerta agrupado", response);
      sentEvents = candidates.length;
    } catch (error) {
      for (const item of candidates) await registerDelivery(item.channelId, item.eventId, "failed", provider, destination, error instanceof Error ? error.message : "erro desconhecido");
    }
  }
  return { grouped: true, sentEvents, evaluated: candidates.length };
}

async function processSummaryAlert(settings: Record<string, string>) {
  if ((settings["alerts.summaryEnabled"] ?? "true") !== "true") return { sent: 0, skipped: "desativado" };
  const provider = settings["whatsapp.provider"] ?? env.WHATSAPP_PROVIDER;
  const schedule = summarySchedule(settings);
  const slot = dueSummarySlot(schedule);
  if (!slot) return { sent: 0, skipped: "fora do horario programado" };

  const alreadySent = await query("SELECT id FROM audit_logs WHERE action='alerts.summary.sent' AND metadata->>'slotKey'=$1 LIMIT 1", [slot.slotKey]);
  if (alreadySent.rowCount) return { sent: 0, skipped: "slot ja enviado", slotKey: slot.slotKey };

  const perChannel = await query<{
    channel_id: string;
    name: string;
    normalized_status: NormalizedStatus;
    falls: number;
    downtime_seconds: number;
    longest_seconds: number;
    last_fall: Date;
  }>(
    `WITH problem_events AS (
      SELECT e.channel_id, c.name, c.normalized_status, e.occurred_at started_at,
        LEAST(
          COALESCE((SELECT e2.occurred_at FROM channel_events e2 WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable' ORDER BY e2.occurred_at LIMIT 1), $2::timestamptz),
          $2::timestamptz
        ) ended_at
      FROM channel_events e
      JOIN channels c ON c.id=e.channel_id
      LEFT JOIN channel_alert_rules r ON r.channel_id=c.id
      WHERE e.to_status <> 'stable'
        AND e.occurred_at >= $1::timestamptz
        AND e.occurred_at < $2::timestamptz
        AND COALESCE(r.muted,false)=false
      UNION ALL
      SELECT c.id channel_id, c.name, c.normalized_status,
        GREATEST(COALESCE(c.unstable_since, $1::timestamptz), $1::timestamptz) started_at,
        $2::timestamptz ended_at
      FROM channels c
      LEFT JOIN channel_alert_rules r ON r.channel_id=c.id
      WHERE c.normalized_status <> 'stable'
        AND COALESCE(c.unstable_since, $1::timestamptz) < $2::timestamptz
        AND COALESCE(r.muted,false)=false
        AND NOT EXISTS (
          SELECT 1 FROM channel_events e
          WHERE e.channel_id=c.id
            AND e.to_status <> 'stable'
            AND e.occurred_at >= $1::timestamptz
            AND e.occurred_at < $2::timestamptz
        )
    )
    SELECT channel_id, name, normalized_status,
      count(*)::int falls,
      COALESCE(sum(EXTRACT(EPOCH FROM (ended_at - started_at)))::int,0) downtime_seconds,
      COALESCE(max(EXTRACT(EPOCH FROM (ended_at - started_at)))::int,0) longest_seconds,
      max(started_at) last_fall
    FROM problem_events
    GROUP BY channel_id, name, normalized_status
    ORDER BY falls DESC, downtime_seconds DESC, longest_seconds DESC, name`,
    [slot.periodStart, slot.periodEnd]
  );

  const sendEmpty = (settings["alerts.summarySendIfEmpty"] ?? "false") === "true";
  if (!perChannel.rows.length && !sendEmpty) {
    await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES (NULL,$1,$2,NULL)", [
      "alerts.summary.skipped",
      JSON.stringify({ slotKey: slot.slotKey, reason: "sem instabilidade no periodo", periodStart: slot.periodStart, periodEnd: slot.periodEnd })
    ]);
    return { sent: 0, skipped: "sem instabilidade no periodo", slotKey: slot.slotKey };
  }

  const totalAffected = perChannel.rows.length;
  const totalFalls = perChannel.rows.reduce((sum, item) => sum + item.falls, 0);
  const limit = summaryLimit(settings);
  const visibleRows = limit ? perChannel.rows.slice(0, limit) : perChannel.rows;
  const list = visibleRows.map((item, index) => {
    const level = severity(item.falls, item.downtime_seconds, item.normalized_status);
    return `${index + 1}. ${item.name}\nStatus atual: ${formatStatus(item.normalized_status)}\nQuedas no período: ${item.falls}\nTempo total fora: ${formatDuration(item.downtime_seconds)}\nMaior queda: ${formatDuration(item.longest_seconds)}\nCriticidade: ${level}`;
  }).join("\n\n");
  const hidden = perChannel.rows.length - visibleRows.length;
  const message = `🚨 Resumo CDN TV - Canais Instáveis\n\nPeríodo: ${slot.periodLabel}\nTotal de canais afetados: ${totalAffected}\nTotal geral de quedas: ${totalFalls}\n\nCanais com mais instabilidade:\n\n${list || "Nenhum canal instável/offline no período."}${hidden > 0 ? `\n\nMais ${hidden} canais ocultos pelo limite configurado.` : ""}\n\nObservação:\nLista enviada automaticamente 2 vezes ao dia para evitar excesso de mensagens.`;
  let sent = 0;
  for (const destination of await activeRecipients(settings["whatsapp.destination"] ?? env.WHATSAPP_DESTINATION, "summary")) {
    try {
      const response = await sendAlertWhatsapp(destination, message, "summary_alert");
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES (NULL,$1,$2,NULL)", [
        "alerts.summary.sent",
        JSON.stringify({
          destination,
          slotKey: slot.slotKey,
          periodStart: slot.periodStart,
          periodEnd: slot.periodEnd,
          totalAffected,
          totalFalls,
          shown: visibleRows.length,
          channels: visibleRows.map((item) => ({
            channelId: item.channel_id,
            name: item.name,
            status: item.normalized_status,
            falls: item.falls,
            downtimeSeconds: item.downtime_seconds,
            longestSeconds: item.longest_seconds,
            severity: severity(item.falls, item.downtime_seconds, item.normalized_status)
          })),
          response
        })
      ]);
      for (const item of perChannel.rows) await registerDelivery(item.channel_id, 0, "sent", provider, destination, "resumo agrupado");
      sent += 1;
    } catch (error) {
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES (NULL,$1,$2,NULL)", [
        "alerts.summary.failed",
        JSON.stringify({ destination, slotKey: slot.slotKey, periodStart: slot.periodStart, periodEnd: slot.periodEnd, error: error instanceof Error ? error.message : "erro desconhecido" })
      ]);
    }
  }
  return { sent, slotKey: slot.slotKey, totalAffected, totalFalls };
}

async function processNightlyAudienceReport(settings: Record<string, string>) {
  if ((settings["alerts.nightlyEnabled"] ?? "true") !== "true") return { sent: 0, skipped: "desativado" };
  const target = parseTime(settings["alerts.nightlyTime"] || "23:55");
  const now = localParts(new Date());
  const currentMinute = now.hours * 60 + now.minutes;
  const dueWindowMinutes = 10;
  if (currentMinute < target.minutes || currentMinute >= target.minutes + dueWindowMinutes) {
    return { sent: 0, skipped: "fora do horario programado" };
  }
  const slotKey = `${now.year}-${String(now.month + 1).padStart(2, "0")}-${String(now.day).padStart(2, "0")}T${target.text}`;
  const alreadySent = await query("SELECT id FROM audit_logs WHERE action='alerts.nightly_audience.sent' AND metadata->>'slotKey'=$1 LIMIT 1", [slotKey]);
  if (alreadySent.rowCount) return { sent: 0, skipped: "slot ja enviado", slotKey };

  const data = await fetchNightlyAudienceData({
    topChannels: Number(settings["alerts.nightlyTopChannels"] || 10),
    topVod: Number(settings["alerts.nightlyTopVod"] || 10)
  });
  const channels = data.channels.map((item, index) => `${index + 1}. ${item.name} - ${item.connections} conexões`).join("\n") || "Sem audiência por canal exposta agora.";
  const vod = data.vod.map((item, index) => `${index + 1}. ${item.name} - ${item.value}`).join("\n") || "Sem métrica de filmes/VOD on demand exposta agora.";
  const message = `🌙 Fechamento da noite CDN TV\n\nHorário: ${formatDate(new Date())}\nTotal viewers CDN agora: ${data.totalChannelConnections}\n\nCanais mais assistidos pelos clientes:\n${channels}\n\nFilmes on demand / VOD:\n${vod}\n\nFontes:\nCanais: ${data.channelsSource}\nVOD: ${data.vodSource}\n\nResumo automático final da noite.`;
  const recipients = await activeRecipients(settings["whatsapp.destination"] ?? env.WHATSAPP_DESTINATION, "nightly");
  if (!recipients.length) return { sent: 0, skipped: "nenhum destinatario ativo", slotKey };

  let sent = 0;
  for (const destination of recipients) {
    try {
      const response = await sendAlertWhatsapp(destination, message, "nightly_audience");
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES (NULL,$1,$2,NULL)", [
        "alerts.nightly_audience.sent",
        JSON.stringify({
          destination,
          slotKey,
          totalChannelConnections: data.totalChannelConnections,
          channels: data.channels,
          vod: data.vod,
          channelsSource: data.channelsSource,
          vodSource: data.vodSource,
          response
        })
      ]);
      sent += 1;
    } catch (error) {
      await query("INSERT INTO audit_logs(user_id, action, metadata, ip) VALUES (NULL,$1,$2,NULL)", [
        "alerts.nightly_audience.failed",
        JSON.stringify({ destination, slotKey, error: error instanceof Error ? error.message : "erro desconhecido" })
      ]);
    }
  }
  return { sent, slotKey, totalChannelConnections: data.totalChannelConnections, vodItems: data.vod.length };
}

async function alertRules(channelId: string, settings: Record<string, string>) {
  const result = await query<{
    min_problem_seconds: number | null;
    min_recovery_seconds: number | null;
    cooldown_minutes: number | null;
    max_alerts_per_hour: number | null;
    max_alerts_per_day: number | null;
    muted: boolean;
  }>("SELECT * FROM channel_alert_rules WHERE channel_id=$1", [channelId]);
  const row = result.rows[0];
  const globalMin = Number(settings["alerts.minProblemSeconds"] ?? 120);
  return {
    minProblemSeconds: row?.min_problem_seconds ?? globalMin,
    minRecoverySeconds: row?.min_recovery_seconds ?? Number(settings["alerts.minRecoverySeconds"] ?? globalMin),
    cooldownMinutes: row?.cooldown_minutes ?? Number(settings["alerts.cooldownMinutes"] ?? 30),
    maxPerHour: row?.max_alerts_per_hour ?? Number(settings["alerts.maxPerChannelHour"] ?? 4),
    maxPerDay: row?.max_alerts_per_day ?? Number(settings["alerts.maxPerChannelDay"] ?? 3),
    muted: row?.muted ?? false
  };
}

async function hadPreviousOutageAlert(channelId: string, occurredAt: Date) {
  const result = await query(
    `SELECT 1 FROM alert_deliveries d
     JOIN channel_events e ON e.id=d.event_id
     WHERE d.channel_id=$1 AND d.status='sent' AND e.to_status <> 'stable' AND e.occurred_at < $2
     ORDER BY d.sent_at DESC LIMIT 1`,
    [channelId, occurredAt]
  );
  return Boolean(result.rowCount);
}

async function isUnderMaintenance(channelId: string) {
  const result = await query(
    `SELECT 1 FROM maintenance_windows
     WHERE active=true
       AND now() BETWEEN starts_at AND ends_at
       AND (scope='global' OR channel_id=$1)
     LIMIT 1`,
    [channelId]
  ).catch(() => ({ rowCount: 0 }));
  return Boolean(result.rowCount);
}

function severity(fallsToday: number, downtimeSeconds: number, status: string) {
  if ((status === "offline" || status === "unstable") && (fallsToday > 5 || downtimeSeconds > 1800)) return "Crítico";
  if (fallsToday > 5 || downtimeSeconds > 1800) return "Alto";
  if (fallsToday >= 3 || downtimeSeconds > 600) return "Médio";
  return "Baixo";
}

function formatDate(date: Date) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium", timeZone: "America/Bahia" }).format(new Date(date));
}

function formatDuration(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((value) => String(value).padStart(2, "0")).join(":");
}

function formatStatus(status: NormalizedStatus) {
  if (status === "stable") return "Stable";
  if (status === "unstable") return "Unstable";
  return "Offline";
}

function summarySchedule(settings: Record<string, string>) {
  const time1 = settings["alerts.summaryTime1"] || "12:00";
  const time2 = settings["alerts.summaryTime2"] || "00:00";
  return [time1, time2].map(parseTime).sort((a, b) => a.minutes - b.minutes);
}

function dueSummarySlot(schedule: Array<{ text: string; minutes: number }>) {
  const now = localParts(new Date());
  const currentMinute = now.hours * 60 + now.minutes;
  const dueWindowMinutes = 10;
  const targetIndex = schedule.findIndex((slot) => currentMinute >= slot.minutes && currentMinute < slot.minutes + dueWindowMinutes);
  if (targetIndex < 0) return null;
  const target = schedule[targetIndex];
  const previous = schedule[(targetIndex - 1 + schedule.length) % schedule.length];
  const startDayOffset = previous.minutes >= target.minutes ? -1 : 0;
  const startLocal = addLocalDays(now, startDayOffset);
  const periodStart = localToUtc(startLocal.year, startLocal.month, startLocal.day, Math.floor(previous.minutes / 60), previous.minutes % 60);
  const periodEnd = localToUtc(now.year, now.month, now.day, Math.floor(target.minutes / 60), target.minutes % 60);
  const slotKey = `${now.year}-${String(now.month + 1).padStart(2, "0")}-${String(now.day).padStart(2, "0")}T${target.text}`;
  return {
    slotKey,
    periodStart,
    periodEnd,
    periodLabel: `${previous.text} até ${target.text}`
  };
}

function summaryLimit(settings: Record<string, string>) {
  const mode = settings["alerts.summaryLimitMode"] || "top10";
  const configured = Number(settings["alerts.summaryMaxChannels"] || 10);
  if (mode === "all") return configured > 0 ? configured : 0;
  if (mode === "top20") return Math.min(configured || 20, 20);
  return Math.min(configured || 10, 10);
}

function parseTime(value: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return { text: "12:00", minutes: 720 };
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return { text: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`, minutes: hours * 60 + minutes };
}

function localParts(date: Date) {
  const local = new Date(date.getTime() - 3 * 60 * 60 * 1000);
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth(),
    day: local.getUTCDate(),
    hours: local.getUTCHours(),
    minutes: local.getUTCMinutes()
  };
}

function addLocalDays(parts: { year: number; month: number; day: number; hours: number; minutes: number }, days: number) {
  const date = new Date(Date.UTC(parts.year, parts.month, parts.day + days, parts.hours, parts.minutes, 0));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth(),
    day: date.getUTCDate(),
    hours: date.getUTCHours(),
    minutes: date.getUTCMinutes()
  };
}

function localToUtc(year: number, month: number, day: number, hours: number, minutes: number) {
  return new Date(Date.UTC(year, month, day, hours + 3, minutes, 0));
}

type RecipientPurpose = "individual" | "summary" | "nightly" | "automation";

async function activeRecipients(fallback: string, purpose: RecipientPurpose) {
  const columnByPurpose: Record<RecipientPurpose, string> = {
    individual: "alert_individual",
    summary: "alert_summary",
    nightly: "alert_nightly",
    automation: "alert_automation"
  };
  const column = columnByPurpose[purpose];
  const result = await query<{ phone: string; quiet_start: string | null; quiet_end: string | null }>(
    `SELECT phone, quiet_start, quiet_end FROM alert_recipients WHERE active = true AND ${column}=true ORDER BY name`
  );
  const recipients = result.rows
    .filter((row) => purpose !== "individual" || !isQuietTime(row.quiet_start, row.quiet_end))
    .map((row) => row.phone);
  if (recipients.length) return recipients;
  return fallback ? [fallback] : [];
}

function isQuietTime(start: string | null, end: string | null) {
  if (!start || !end) return false;
  const startMinute = parseTime(start).minutes;
  const endMinute = parseTime(end).minutes;
  if (startMinute === endMinute) return false;
  const now = localParts(new Date());
  const current = now.hours * 60 + now.minutes;
  if (startMinute < endMinute) return current >= startMinute && current < endMinute;
  return current >= startMinute || current < endMinute;
}

async function registerDelivery(channelId: string, eventId: number, status: "sent" | "skipped" | "failed", provider: string, destination: string, reason?: string | null, response?: unknown) {
  await query(
    "INSERT INTO alert_deliveries(channel_id, event_id, status, reason, provider, destination, response) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [channelId, eventId || null, status, reason || null, provider, destination, response ? JSON.stringify(response) : null]
  );
}

async function sendAlertWhatsapp(destination: string, message: string, source: string) {
  const result = await sendWhatsAppNotification({
    to: destination,
    message,
    type: "generic_alert",
    metadata: { source: `alert.service.${source}` }
  });
  if (!result.success) throw new Error(result.error || "Falha ao enviar WhatsApp");
  return result.response;
}
