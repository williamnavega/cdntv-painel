import { query } from "../db/pool.js";
import { fetchCdnPath } from "./cdn-client.service.js";

type PrometheusVectorResult = {
  metric?: Record<string, string | undefined>;
  value?: [number, string];
};

export async function fetchChannelViewers(input: { limit?: number } = {}) {
  const limit = Math.min(Math.max(input.limit || 50, 1), 2000);
  const datasource = await edgeDatasourceUrl();
  const url = new URL("/api/v1/query", datasource);
  url.searchParams.set("query", 'cdntv_delivery_viewers{ch=~".+"}');
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Prometheus viewers indisponivel: HTTP ${response.status}`);
  const payload = await response.json() as { status?: string; data?: { result?: PrometheusVectorResult[] } };
  if (payload.status !== "success") throw new Error("Prometheus viewers retornou resposta invalida");
  const rows = (payload.data?.result || [])
    .map((item) => ({
      name: item.metric?.ch || "-",
      connections: Number(item.value?.[1] || 0)
    }))
    .filter((item) => item.name && item.name !== "-")
    .sort((a, b) => b.connections - a.connections || a.name.localeCompare(b.name));
  const total = rows.reduce((sum, item) => sum + item.connections, 0);
  return {
    total,
    source: 'Prometheus Edge: cdntv_delivery_viewers{ch=~".+"}',
    channels: rows.slice(0, limit)
  };
}

export async function recordChannelAudienceSnapshot() {
  const snapshot = await fetchChannelViewers({ limit: 2000 });
  if (!snapshot.channels.length) return { inserted: 0, source: snapshot.source, total: snapshot.total };
  const values: string[] = [];
  const params: unknown[] = [];
  snapshot.channels.forEach((channel, index) => {
    const base = index * 4;
    values.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4})`);
    params.push(channel.name, normalizeName(channel.name), Math.max(Number(channel.connections || 0), 0), snapshot.source);
  });
  await query(
    `INSERT INTO channel_audience_samples(channel_name, normalized_name, connections, source)
     VALUES ${values.join(",")}`,
    params
  );
  return { inserted: snapshot.channels.length, source: snapshot.source, total: snapshot.total };
}

export async function fetchNightlyAudienceData(input: { topChannels?: number; topVod?: number } = {}) {
  const topChannels = Math.min(Math.max(input.topChannels || 10, 1), 50);
  const topVod = Math.min(Math.max(input.topVod || 10, 1), 50);
  const [channels, vod] = await Promise.all([
    fetchChannelViewers().catch((error) => ({
      total: 0,
      source: error instanceof Error ? error.message : "Prometheus viewers indisponivel",
      channels: []
    })),
    fetchTopVod(topVod).catch((error) => ({
      source: error instanceof Error ? error.message : "Prometheus VOD indisponivel",
      items: []
    }))
  ]);
  return {
    channels: channels.channels.slice(0, topChannels),
    channelsSource: channels.source,
    totalChannelConnections: channels.total,
    vod: vod.items,
    vodSource: vod.source
  };
}

async function fetchTopVod(limit: number) {
  const datasource = await edgeDatasourceUrl();
  const namesUrl = new URL("/api/v1/label/__name__/values", datasource);
  const namesResponse = await fetch(namesUrl, { headers: { Accept: "application/json" } });
  if (!namesResponse.ok) throw new Error(`Prometheus metricas VOD indisponiveis: HTTP ${namesResponse.status}`);
  const namesPayload = await namesResponse.json() as { status?: string; data?: string[] };
  const metricNames = (namesPayload.data || [])
    .filter((name) => /vod/i.test(name) && /(view|viewer|play|total|request)/i.test(name))
    .slice(0, 8);
  for (const metricName of metricNames) {
    const rows = await prometheusQuery(`topk(${limit}, ${metricName})`).catch(() => []);
    const items = rows
      .map((item) => ({
        name: firstLabel(item.metric || {}, ["vod", "title", "name", "content", "media", "video", "asset", "item", "stream"]) || metricName,
        value: Number(item.value?.[1] || 0),
        metric: metricName
      }))
      .filter((item) => item.name && item.value > 0)
      .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
      .slice(0, limit);
    if (items.length) return { source: `Prometheus Edge: ${metricName}`, items };
  }
  return { source: "Prometheus Edge: nenhuma metrica VOD exposta agora", items: [] as Array<{ name: string; value: number; metric: string }> };
}

async function prometheusQuery(promql: string) {
  const datasource = await edgeDatasourceUrl();
  const url = new URL("/api/v1/query", datasource);
  url.searchParams.set("query", promql);
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Prometheus indisponivel: HTTP ${response.status}`);
  const payload = await response.json() as { status?: string; data?: { result?: PrometheusVectorResult[] } };
  if (payload.status !== "success") throw new Error("Prometheus retornou resposta invalida");
  return payload.data?.result || [];
}

function firstLabel(metric: Record<string, string | undefined>, labels: string[]) {
  for (const label of labels) {
    const value = metric[label];
    if (value) return value;
  }
  return "";
}

function normalizeName(value: string) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

async function edgeDatasourceUrl() {
  try {
    const { html } = await fetchCdnPath("/api/datasources/name/Edge");
    const data = JSON.parse(html) as { url?: string };
    if (data.url) return data.url;
  } catch {
    // Fallback abaixo mantém o painel funcionando se a API do Grafana mudar.
  }
  return "http://45.184.114.98:9090";
}
