import { query } from "../db/pool.js";
import PDFDocument from "pdfkit";

export type BadChannelReportRow = {
  number: number | null;
  name: string;
  normalized_status: string;
  current_status: string;
  bitrate_kbps: number | null;
  last_seen_at: Date | null;
  last_changed_at: Date | null;
  unstable_since: Date | null;
  falls_period: number;
  downtime_seconds: number;
  longest_downtime_seconds: number;
  mttr_seconds: number;
  first_fall_at: Date | null;
  last_fall_at: Date | null;
  last_recovery_at: Date | null;
  alerts_sent: number;
  avg_kbps: number | null;
  min_kbps: number | null;
  max_kbps: number | null;
  sample_count: number;
  variation_percent: number;
  active_bitrate_drop_percent: number | null;
  active_bitrate_drop_seconds: number | null;
  disabled_status: string | null;
  disabled_reason: string | null;
  severity: string;
  supplier_summary: string;
};

const allowedPeriods = new Set(["24 hours", "7 days", "30 days"]);

export function normalizeReportPeriod(value: unknown) {
  const period = String(value || "7 days");
  return allowedPeriods.has(period) ? period : "7 days";
}

export async function buildBadChannelsReport(period: string, limit = 500) {
  const normalizedPeriod = normalizeReportPeriod(period);
  const rows = await query<BadChannelReportRow>(
    `WITH params AS (
      SELECT now() - ($1::text)::interval AS start_at, now() AS end_at
    ), problem_events AS (
      SELECT c.id channel_id,
        GREATEST(e.occurred_at, p.start_at) started_at,
        LEAST(COALESCE((
          SELECT e2.occurred_at FROM channel_events e2
          WHERE e2.channel_id=e.channel_id AND e2.occurred_at > e.occurred_at AND e2.to_status='stable'
          ORDER BY e2.occurred_at LIMIT 1
        ), p.end_at), p.end_at) ended_at,
        e.occurred_at raw_started_at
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
    ), event_stats AS (
      SELECT pe.channel_id,
        count(*)::int falls_period,
        coalesce(sum(EXTRACT(EPOCH FROM (pe.ended_at - pe.started_at)))::int,0) downtime_seconds,
        coalesce(max(EXTRACT(EPOCH FROM (pe.ended_at - pe.started_at)))::int,0) longest_downtime_seconds,
        coalesce(avg(EXTRACT(EPOCH FROM (pe.ended_at - pe.started_at)))::int,0) mttr_seconds,
        min(pe.raw_started_at) first_fall_at,
        max(pe.raw_started_at) last_fall_at,
        max(pe.ended_at) FILTER (WHERE pe.ended_at < (SELECT end_at FROM params)) last_recovery_at
      FROM problem_events pe
      GROUP BY pe.channel_id
    ), sample_stats AS (
      SELECT s.channel_id,
        avg(s.bitrate_kbps)::int avg_kbps,
        min(s.bitrate_kbps)::int min_kbps,
        max(s.bitrate_kbps)::int max_kbps,
        count(*)::int sample_count,
        CASE WHEN avg(s.bitrate_kbps) > 0
          THEN round((stddev_pop(s.bitrate_kbps)::numeric / avg(s.bitrate_kbps)) * 100)::int
          ELSE 0
        END variation_percent
      FROM channel_samples s
      CROSS JOIN params p
      WHERE s.collected_at BETWEEN p.start_at AND p.end_at
        AND s.bitrate_kbps IS NOT NULL
        AND s.bitrate_kbps > 0
      GROUP BY s.channel_id
    ), alert_stats AS (
      SELECT d.channel_id, count(*)::int alerts_sent
      FROM alert_deliveries d
      CROSS JOIN params p
      WHERE d.status='sent' AND d.sent_at BETWEEN p.start_at AND p.end_at
      GROUP BY d.channel_id
    ), active_bitrate AS (
      SELECT DISTINCT ON (e.channel_id)
        e.channel_id,
        e.drop_percent active_bitrate_drop_percent,
        EXTRACT(EPOCH FROM (now() - e.started_at))::int active_bitrate_drop_seconds
      FROM channel_bitrate_events e
      WHERE e.status='active'
      ORDER BY e.channel_id, e.started_at DESC
    ), disabled AS (
      SELECT DISTINCT ON (d.channel_id)
        d.channel_id,
        d.status disabled_status,
        d.reason disabled_reason
      FROM disabled_channels d
      WHERE d.status='disabled'
      ORDER BY d.channel_id, d.created_at DESC
    ), scored AS (
      SELECT c.number, c.name, c.normalized_status, c.current_status, c.bitrate_kbps,
        c.last_seen_at, c.last_changed_at, c.unstable_since,
        coalesce(es.falls_period,0) falls_period,
        coalesce(es.downtime_seconds,0) downtime_seconds,
        coalesce(es.longest_downtime_seconds,0) longest_downtime_seconds,
        coalesce(es.mttr_seconds,0) mttr_seconds,
        es.first_fall_at,
        es.last_fall_at,
        es.last_recovery_at,
        coalesce(al.alerts_sent,0) alerts_sent,
        ss.avg_kbps,
        ss.min_kbps,
        ss.max_kbps,
        coalesce(ss.sample_count,0) sample_count,
        coalesce(ss.variation_percent,0) variation_percent,
        ab.active_bitrate_drop_percent,
        ab.active_bitrate_drop_seconds,
        d.disabled_status,
        d.disabled_reason,
        CASE
          WHEN c.normalized_status IN ('unstable','offline') AND (coalesce(es.downtime_seconds,0) >= 1800 OR coalesce(es.falls_period,0) >= 5 OR coalesce(ab.active_bitrate_drop_percent,0) >= 70) THEN 'Crítico'
          WHEN c.normalized_status IN ('unstable','offline') OR coalesce(es.downtime_seconds,0) >= 1800 OR coalesce(es.falls_period,0) >= 5 OR coalesce(ss.variation_percent,0) >= 50 THEN 'Alto'
          WHEN coalesce(es.downtime_seconds,0) >= 600 OR coalesce(es.falls_period,0) >= 3 OR coalesce(ss.variation_percent,0) >= 25 OR coalesce(ab.active_bitrate_drop_percent,0) >= 50 THEN 'Médio'
          ELSE 'Baixo'
        END severity,
        concat_ws(' | ',
          CASE WHEN c.normalized_status <> 'stable' THEN 'Status atual ' || c.normalized_status END,
          CASE WHEN coalesce(es.falls_period,0) > 0 THEN coalesce(es.falls_period,0)::text || ' quedas no período' END,
          CASE WHEN coalesce(es.downtime_seconds,0) > 0 THEN 'tempo fora ' || coalesce(es.downtime_seconds,0)::text || 's' END,
          CASE WHEN coalesce(ss.variation_percent,0) >= 10 THEN 'oscilação bitrate ' || coalesce(ss.variation_percent,0)::text || '%' END,
          CASE WHEN ab.active_bitrate_drop_percent IS NOT NULL THEN 'queda bitrate ativa ' || ab.active_bitrate_drop_percent::text || '%' END,
          CASE WHEN d.disabled_status IS NOT NULL THEN 'desativado: ' || coalesce(d.disabled_reason,'sem motivo') END
        ) supplier_summary
      FROM channels c
      LEFT JOIN event_stats es ON es.channel_id=c.id
      LEFT JOIN sample_stats ss ON ss.channel_id=c.id
      LEFT JOIN alert_stats al ON al.channel_id=c.id
      LEFT JOIN active_bitrate ab ON ab.channel_id=c.id
      LEFT JOIN disabled d ON d.channel_id=c.id
    )
    SELECT *
    FROM scored
    WHERE current_status !~* 'deslig|disabled|manual'
      AND (
        normalized_status <> 'stable'
        OR falls_period > 0
        OR downtime_seconds > 0
        OR variation_percent >= 10
        OR active_bitrate_drop_percent IS NOT NULL
        OR disabled_status IS NOT NULL
      )
    ORDER BY
      CASE severity WHEN 'Crítico' THEN 0 WHEN 'Alto' THEN 1 WHEN 'Médio' THEN 2 ELSE 3 END,
      downtime_seconds DESC,
      falls_period DESC,
      variation_percent DESC,
      name
    LIMIT $2`,
    [normalizedPeriod, limit]
  );

  return {
    generatedAt: new Date().toISOString(),
    period: normalizedPeriod,
    total: rows.rows.length,
    rows: rows.rows
  };
}

export function badChannelsReportToCsv(report: Awaited<ReturnType<typeof buildBadChannelsReport>>) {
  const headers = [
    "Periodo",
    "Gerado em",
    "Numero",
    "Canal",
    "Status normalizado",
    "Status CDN",
    "Criticidade",
    "Resumo para fornecedor",
    "Quedas no periodo",
    "Tempo fora",
    "Maior queda",
    "MTTR",
    "Primeira queda",
    "Ultima queda",
    "Ultima recuperacao",
    "Alertas enviados",
    "Bitrate atual kbps",
    "Bitrate medio kbps",
    "Bitrate minimo kbps",
    "Bitrate maximo kbps",
    "Oscilacao bitrate %",
    "Amostras bitrate",
    "Queda bitrate ativa %",
    "Tempo queda bitrate ativa",
    "Ultima coleta do canal",
    "Ultima mudanca",
    "Instavel desde",
    "Canal desativado",
    "Motivo desativacao"
  ];

  const lines = report.rows.map((row) => [
    report.period,
    report.generatedAt,
    row.number ?? "",
    row.name,
    row.normalized_status,
    row.current_status,
    row.severity,
    row.supplier_summary || "-",
    row.falls_period,
    formatDuration(row.downtime_seconds),
    formatDuration(row.longest_downtime_seconds),
    formatDuration(row.mttr_seconds),
    formatDate(row.first_fall_at),
    formatDate(row.last_fall_at),
    formatDate(row.last_recovery_at),
    row.alerts_sent,
    row.bitrate_kbps ?? "",
    row.avg_kbps ?? "",
    row.min_kbps ?? "",
    row.max_kbps ?? "",
    row.variation_percent,
    row.sample_count,
    row.active_bitrate_drop_percent ?? "",
    row.active_bitrate_drop_seconds == null ? "" : formatDuration(row.active_bitrate_drop_seconds),
    formatDate(row.last_seen_at),
    formatDate(row.last_changed_at),
    formatDate(row.unstable_since),
    row.disabled_status ? "Sim" : "Nao",
    row.disabled_reason || ""
  ]);

  return `sep=;\r\n${[headers, ...lines].map((line) => line.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

export function badChannelsReportToExcelCsvBuffer(report: Awaited<ReturnType<typeof buildBadChannelsReport>>) {
  return Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(badChannelsReportToCsv(report), "utf16le")
  ]);
}

export async function badChannelsReportToPdf(report: Awaited<ReturnType<typeof buildBadChannelsReport>>) {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 36, bufferPages: true, info: { Title: "Relatório CDN TV - Canais com Problema" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));

    const critical = report.rows.filter((row) => row.severity === "Crítico").length;
    const high = report.rows.filter((row) => row.severity === "Alto").length;
    const medium = report.rows.filter((row) => row.severity === "Médio").length;
    const totalFalls = report.rows.reduce((sum, row) => sum + row.falls_period, 0);
    const totalDowntime = report.rows.reduce((sum, row) => sum + row.downtime_seconds, 0);
    const topRows = report.rows.slice(0, 120);

    addPdfHeader(doc, report);
    doc.moveDown(0.7);
    doc.fontSize(10).fillColor("#334155")
      .text(`Canais no relatório: ${report.total}`, 36, doc.y, { continued: true })
      .text(`   Quedas: ${totalFalls}`, { continued: true })
      .text(`   Tempo fora: ${formatDuration(totalDowntime)}`);
    doc.text(`Criticidade: ${critical} crítico(s), ${high} alto(s), ${medium} médio(s).`);
    doc.moveDown(0.8);
    doc.fontSize(9).fillColor("#475569").text(
      "Este relatório consolida quedas, tempo fora, status atual e oscilação de bitrate a partir do monitor local CDN TV. Use-o para acionar o fornecedor com evidências objetivas.",
      { width: 520 }
    );
    doc.moveDown(1);

    for (const [index, row] of topRows.entries()) {
      ensurePdfSpace(doc, 86);
      drawChannelBlock(doc, row, index + 1);
    }

    if (report.rows.length > topRows.length) {
      ensurePdfSpace(doc, 40);
      doc.fontSize(9).fillColor("#64748b").text(`PDF limitado aos ${topRows.length} canais mais críticos. O CSV contém ${report.rows.length} registros.`);
    }

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      doc.fontSize(8).fillColor("#94a3b8").text(`Página ${i + 1} de ${range.count}`, 36, 812, { align: "right", width: 520 });
    }
    doc.end();
  });
}

export function formatDuration(seconds: number | null | undefined) {
  const total = Math.max(0, Number(seconds || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return [hours, minutes, secs].map((part) => String(part).padStart(2, "0")).join(":");
}

function formatDate(value: Date | string | null | undefined) {
  if (!value) return "";
  return new Date(value).toISOString();
}

function csvCell(value: unknown) {
  const text = String(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}

function addPdfHeader(doc: PDFKit.PDFDocument, report: Awaited<ReturnType<typeof buildBadChannelsReport>>) {
  doc.fontSize(16).fillColor("#0f172a").text("Relatório CDN TV - Canais com Problema", 36, 36);
  doc.fontSize(9).fillColor("#475569").text(`Período: ${periodLabel(report.period)}    Gerado em: ${formatDisplayDate(report.generatedAt)}`, 36, 59);
  doc.moveTo(36, 78).lineTo(559, 78).strokeColor("#cbd5e1").stroke();
  doc.y = 92;
}

function drawChannelBlock(doc: PDFKit.PDFDocument, row: BadChannelReportRow, index: number) {
  const y = doc.y;
  const severityColor = row.severity === "Crítico" ? "#dc2626" : row.severity === "Alto" ? "#f97316" : row.severity === "Médio" ? "#ca8a04" : "#059669";
  doc.roundedRect(36, y, 523, 74, 4).strokeColor("#dbe3ee").stroke();
  doc.fontSize(10).fillColor("#0f172a").text(`${index}. ${row.name}`, 46, y + 9, { width: 310, ellipsis: true });
  doc.fontSize(8).fillColor("#64748b").text(`Nº ${row.number ?? "-"} · Status CDN: ${row.current_status}`, 46, y + 25, { width: 310, ellipsis: true });
  doc.fontSize(9).fillColor(severityColor).text(row.severity, 480, y + 9, { width: 65, align: "right" });
  doc.fontSize(8).fillColor("#334155")
    .text(`Quedas: ${row.falls_period}`, 46, y + 43, { continued: true })
    .text(`   Tempo fora: ${formatDuration(row.downtime_seconds)}`, { continued: true })
    .text(`   Maior queda: ${formatDuration(row.longest_downtime_seconds)}`);
  doc.text(`Bitrate: atual ${row.bitrate_kbps ?? "-"} kbps · médio ${row.avg_kbps ?? "-"} · min ${row.min_kbps ?? "-"} · max ${row.max_kbps ?? "-"} · oscilação ${row.variation_percent}%`, 46, y + 56, { width: 500, ellipsis: true });
  doc.fontSize(8).fillColor("#64748b").text(row.supplier_summary || "-", 360, y + 25, { width: 185, height: 28, ellipsis: true });
  doc.y = y + 84;
}

function ensurePdfSpace(doc: PDFKit.PDFDocument, height: number) {
  if (doc.y + height > 790) {
    doc.addPage();
    doc.y = 36;
  }
}

function periodLabel(period: string) {
  return { "24 hours": "24 horas", "7 days": "7 dias", "30 days": "30 dias" }[period] || period;
}

function formatDisplayDate(value: Date | string) {
  return new Date(value).toLocaleString("pt-BR", { timeZone: "America/Bahia" });
}
