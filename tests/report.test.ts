import assert from "node:assert/strict";
import test from "node:test";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-12345678901234567890";
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "12345678901234567890123456789012";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://test:test@localhost:5432/test";

const { badChannelsReportToCsv, badChannelsReportToExcelCsvBuffer, badChannelsReportToPdf, formatDuration, normalizeReportPeriod } = await import("../src/services/report.service.js");

test("normaliza periodo permitido para relatorio de fornecedor", () => {
  assert.equal(normalizeReportPeriod("24 hours"), "24 hours");
  assert.equal(normalizeReportPeriod("30 days"), "30 days");
  assert.equal(normalizeReportPeriod("12 months"), "7 days");
});

test("formata duracao em HH:mm:ss", () => {
  assert.equal(formatDuration(0), "00:00:00");
  assert.equal(formatDuration(65), "00:01:05");
  assert.equal(formatDuration(3671), "01:01:11");
});

test("gera CSV com colunas tecnicas para fornecedor", () => {
  const csv = badChannelsReportToCsv({
    generatedAt: "2026-05-26T10:00:00.000Z",
    period: "7 days",
    total: 1,
    rows: [{
      number: 10,
      name: 'ESPN "HD"',
      normalized_status: "unstable",
      current_status: "Unstable",
      bitrate_kbps: 1200,
      last_seen_at: new Date("2026-05-26T09:59:00.000Z"),
      last_changed_at: new Date("2026-05-26T09:40:00.000Z"),
      unstable_since: new Date("2026-05-26T09:40:00.000Z"),
      falls_period: 4,
      downtime_seconds: 605,
      longest_downtime_seconds: 300,
      mttr_seconds: 151,
      first_fall_at: new Date("2026-05-25T09:00:00.000Z"),
      last_fall_at: new Date("2026-05-26T09:40:00.000Z"),
      last_recovery_at: null,
      alerts_sent: 2,
      avg_kbps: 2200,
      min_kbps: 300,
      max_kbps: 3300,
      sample_count: 80,
      variation_percent: 52,
      active_bitrate_drop_percent: 70,
      active_bitrate_drop_seconds: 180,
      disabled_status: null,
      disabled_reason: null,
      severity: "Alto",
      supplier_summary: "Status atual unstable | oscilação bitrate 52%"
    }]
  });
  assert.match(csv, /"Canal";"Status normalizado";"Status CDN";"Criticidade"/);
  assert.match(csv, /"ESPN ""HD"""/);
  assert.match(csv, /"00:10:05"/);
  assert.match(csv, /"Status atual unstable \| oscilação bitrate 52%"/);
});

test("gera CSV em UTF-16LE para Excel preservar acentos", () => {
  const buffer = badChannelsReportToExcelCsvBuffer({
    generatedAt: "2026-05-26T10:00:00.000Z",
    period: "24 hours",
    total: 0,
    rows: []
  });
  assert.equal(buffer[0], 0xff);
  assert.equal(buffer[1], 0xfe);
  assert.match(buffer.subarray(2).toString("utf16le"), /sep=;/);
});

test("gera PDF valido do relatorio", async () => {
  const pdf = await badChannelsReportToPdf({
    generatedAt: "2026-05-26T10:00:00.000Z",
    period: "24 hours",
    total: 0,
    rows: []
  });
  assert.equal(pdf.subarray(0, 4).toString("ascii"), "%PDF");
});

test("consulta do relatorio exclui canais desligados manualmente", async () => {
  const source = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../src/services/report.service.ts", import.meta.url), "utf8"));
  assert.match(source, /current_status !~\* 'deslig\|disabled\|manual'/);
});
