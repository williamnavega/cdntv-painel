import { Router } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { authenticate, requireAdmin } from "../middleware/auth.js";
import { proxyCdntvAuth, testProvider, upsertProvider } from "../services/cdntv-proxy.service.js";
import { proxySettings } from "../services/cdntv-proxy.service.js";
import { listCredentials, upsertCredential } from "../services/integration-credentials.service.js";

export const cdntvProxyRouter = Router();
export const cdntvAdminRouter = Router();

cdntvProxyRouter.all("/auth", async (req, res, next) => {
  try {
    const raw = req.method === "POST" ? { ...req.query, ...req.body } : req.query;
    const params = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, Array.isArray(value) ? String(value[0]) : String(value ?? "")]));
    const result = await proxyCdntvAuth({ method: req.method === "POST" ? "POST" : "GET", params, ip: req.ip });
    res.status(result.status).type("text/plain").send(result.body);
  } catch (error) {
    next(error);
  }
});

cdntvAdminRouter.use(authenticate, requireAdmin);

cdntvAdminRouter.get("/providers", async (_req, res) => {
  const providers = await query(
    `SELECT id, name, api_url, integration_type, priority, active, method, timeout_ms, custom_headers, notes,
     last_checked_at, last_status, last_result, last_response_ms, failure_count, circuit_open_until
     FROM cdntv_providers ORDER BY priority ASC, name ASC`
  );
  res.json({ providers: providers.rows });
});

cdntvAdminRouter.get("/proxy-settings", async (_req, res) => {
  res.json({ settings: await proxySettings() });
});

cdntvAdminRouter.put("/proxy-settings", async (req, res) => {
  const body = proxySettingsSchema.parse(req.body);
  for (const [key, value] of Object.entries({
    "mkauth.enabled": body.enabled,
    "mkauth.host": body.host,
    "mkauth.endpoint": body.endpoint,
    "mkauth.method": body.method,
    "mkauth.timeoutMs": body.timeoutMs,
    "mkauth.credentialId": body.credentialId || "",
    "mkauth.cacheTtlSeconds": body.cacheTtlSeconds,
    "mkauth.offlinePolicy": body.offlinePolicy,
    "channelAuto.enabled": body.channelAutoEnabled,
    "channelAuto.minUnstableMinutes": body.channelAutoMinUnstableMinutes,
    "channelAuto.occurrences": body.channelAutoOccurrences,
    "channelAuto.mode": body.channelAutoMode,
    "channelAuto.notifyBeforeDisable": body.channelAutoNotifyBeforeDisable
  })) {
    await query(
      `INSERT INTO cdntv_proxy_settings(key,value,updated_at) VALUES ($1,$2,now())
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
      [key, String(value)]
    );
  }
  res.json({ ok: true });
});

cdntvAdminRouter.get("/credentials", async (_req, res) => {
  res.json({ credentials: await listCredentials() });
});

cdntvAdminRouter.post("/credentials", async (req, res) => {
  const body = credentialSchema.parse(req.body);
  res.status(201).json({ credential: await upsertCredential(body) });
});

cdntvAdminRouter.put("/credentials/:id", async (req, res) => {
  const body = credentialSchema.parse({ ...req.body, id: req.params.id });
  res.json({ credential: await upsertCredential(body) });
});

cdntvAdminRouter.delete("/credentials/:id", async (req, res) => {
  await query("DELETE FROM integration_credentials WHERE id=$1", [req.params.id]);
  res.json({ ok: true });
});

cdntvAdminRouter.get("/mkauth/logs", async (req, res) => {
  const login = String(req.query.login || "");
  const logs = await query(
    `SELECT * FROM mkauth_check_logs WHERE ($1='' OR login ILIKE '%' || $1 || '%') ORDER BY created_at DESC LIMIT 200`,
    [login]
  );
  res.json({ logs: logs.rows });
});

cdntvAdminRouter.get("/disabled-channels", async (_req, res) => {
  const rows = await query(
    `SELECT d.*, c.name, c.number, c.normalized_status
     FROM disabled_channels d JOIN channels c ON c.id=d.channel_id
     ORDER BY d.created_at DESC LIMIT 200`
  );
  res.json({ channels: rows.rows });
});

cdntvAdminRouter.post("/disabled-channels/:id/reactivate", async (req, res) => {
  const row = await query("UPDATE disabled_channels SET status='reactivated', reactivated_at=now() WHERE id=$1 RETURNING id", [req.params.id]);
  if (!row.rowCount) return res.status(404).json({ error: "Registro nao encontrado" });
  res.json({ ok: true });
});

cdntvAdminRouter.post("/providers", async (req, res) => {
  const body = providerSchema.parse(req.body);
  res.status(201).json({ provider: await upsertProvider(body) });
});

cdntvAdminRouter.put("/providers/:id", async (req, res) => {
  const body = providerSchema.parse({ ...req.body, id: req.params.id });
  res.json({ provider: await upsertProvider(body) });
});

cdntvAdminRouter.delete("/providers/:id", async (req, res) => {
  await query("DELETE FROM cdntv_providers WHERE id=$1", [req.params.id]);
  res.json({ ok: true });
});

cdntvAdminRouter.post("/providers/:id/test", async (req, res) => {
  const params = z.record(z.string()).default({ username: "teste", ip: "127.0.0.1" }).parse(req.body?.params || {});
  res.json({ result: await testProvider(req.params.id, params) });
});

cdntvAdminRouter.get("/logs", async (req, res) => {
  const login = String(req.query.login || "");
  const status = String(req.query.status || "");
  const providerId = String(req.query.providerId || "");
  const logs = await query(
    `SELECT l.*, p.name provider_current_name FROM cdntv_auth_logs l LEFT JOIN cdntv_providers p ON p.id=l.provider_id
     WHERE ($1='' OR l.login ILIKE '%' || $1 || '%') AND ($2='' OR l.status=$2) AND ($3='' OR l.provider_id::text=$3)
     ORDER BY l.created_at DESC LIMIT 300`,
    [login, status, providerId]
  );
  res.json({ logs: logs.rows });
});

cdntvAdminRouter.get("/dashboard", async (_req, res) => {
  const [kpi, hourly, failures, used, recent, authStatus, avgByProvider, mkauthBlocked] = await Promise.all([
    query(`SELECT count(*)::int total,
      count(*) FILTER (WHERE found=true)::int authorized,
      count(*) FILTER (WHERE status='denied')::int denied,
      count(*) FILTER (WHERE status='timeout')::int timeouts,
      coalesce(round(avg(response_ms))::int,0) avg_ms
      FROM cdntv_auth_logs WHERE created_at > now() - interval '24 hours'`),
    query(`SELECT date_trunc('hour', created_at) AS bucket, count(*)::int total FROM cdntv_auth_logs WHERE created_at > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`),
    query(`SELECT coalesce(provider_name,'-') provider, count(*)::int total FROM cdntv_auth_logs WHERE status IN ('timeout','http_error','error','invalid_response') AND created_at > now() - interval '24 hours' GROUP BY 1 ORDER BY total DESC LIMIT 10`),
    query(`SELECT coalesce(provider_name,'-') provider, count(*)::int total FROM cdntv_auth_logs WHERE found=true AND created_at > now() - interval '7 days' GROUP BY 1 ORDER BY total DESC LIMIT 10`),
    query(`SELECT login, client_ip, provider_name, status, http_status, response_ms, found, created_at FROM cdntv_auth_logs ORDER BY created_at DESC LIMIT 20`),
    query(`SELECT CASE WHEN found=true THEN 'Autorizadas' ELSE 'Negadas' END status, count(*)::int total FROM cdntv_auth_logs WHERE created_at > now() - interval '24 hours' GROUP BY 1`),
    query(`SELECT coalesce(provider_name,'-') provider, coalesce(round(avg(response_ms))::int,0) avg_ms FROM cdntv_auth_logs WHERE created_at > now() - interval '24 hours' GROUP BY 1 ORDER BY avg_ms DESC LIMIT 10`),
    query(`SELECT date_trunc('hour', created_at) AS bucket, count(*)::int total FROM mkauth_check_logs WHERE status='blocked' AND created_at > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`)
  ]);
  const offline = await query("SELECT count(*)::int total FROM cdntv_providers WHERE active=true AND last_status='offline'");
  res.json({ kpi: { ...kpi.rows[0], offline: offline.rows[0].total }, hourly: hourly.rows, failures: failures.rows, used: used.rows, recent: recent.rows, authStatus: authStatus.rows, avgByProvider: avgByProvider.rows, mkauthBlocked: mkauthBlocked.rows });
});

const providerSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1),
  apiUrl: z.string().url(),
  integrationType: z.enum(["SGP", "Hubsoft", "Technobox", "Generico"]),
  priority: z.number().int().min(1),
  active: z.boolean(),
  method: z.enum(["GET", "POST"]),
  timeoutMs: z.number().int().min(1000).max(60000),
  token: z.string().optional(),
  customHeaders: z.record(z.string()).optional(),
  notes: z.string().optional()
});

const credentialSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1),
  integrationKey: z.string().optional(),
  key: z.string().optional(),
  token: z.string().optional(),
  secret: z.string().optional(),
  active: z.boolean(),
  notes: z.string().optional()
});

const proxySettingsSchema = z.object({
  enabled: z.enum(["true", "false"]),
  host: z.string().min(1),
  endpoint: z.string().optional().default(""),
  method: z.enum(["GET", "POST"]),
  timeoutMs: z.coerce.number().int().min(1000).max(60000),
  credentialId: z.string().optional().default(""),
  cacheTtlSeconds: z.coerce.number().int().min(10).max(86400),
  offlinePolicy: z.enum(["allow", "block"]),
  channelAutoEnabled: z.enum(["true", "false"]).default("false"),
  channelAutoMinUnstableMinutes: z.coerce.number().int().min(1).max(1440).default(30),
  channelAutoOccurrences: z.coerce.number().int().min(1).max(100).default(3),
  channelAutoMode: z.enum(["alert_only", "suggest", "disable"]).default("suggest"),
  channelAutoNotifyBeforeDisable: z.enum(["true", "false"]).default("true")
});
