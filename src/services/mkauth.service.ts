import { createHash } from "node:crypto";
import { query } from "../db/pool.js";
import { getCredential, credentialSecrets } from "./integration-credentials.service.js";

type MkauthSettings = Record<string, string>;

export async function checkMkauthClient(input: {
  requestId: string;
  login: string;
  params: Record<string, string>;
  ip?: string;
  settings: MkauthSettings;
}) {
  if (input.settings["mkauth.enabled"] !== "true") {
    await logMkauth(input, { status: "skipped", rule: "disabled" });
    return { blocked: false, status: "skipped", reason: "MKAuth desativado" };
  }
  if (!input.login) {
    await logMkauth(input, { status: "skipped", rule: "missing_login" });
    return { blocked: false, status: "skipped", reason: "login ausente" };
  }

  const cacheKey = createHash("sha256").update(input.login).digest("hex");
  const cached = await query<{ blocked: boolean; status: string; reason: string | null; response_body: string | null }>(
    "SELECT blocked, status, reason, response_body FROM mkauth_client_status_cache WHERE cache_key=$1 AND expires_at > now()",
    [cacheKey]
  );
  if (cached.rowCount) {
    const row = cached.rows[0];
    await logMkauth(input, { status: row.blocked ? "blocked" : "allowed", rule: "cache", body: row.response_body || "", error: row.reason || undefined });
    return { blocked: row.blocked, status: row.status, reason: row.reason || "cache MKAuth" };
  }

  const endpoint = input.settings["mkauth.endpoint"] || "";
  if (!endpoint) {
    await logMkauth(input, { status: "skipped", rule: "endpoint_missing" });
    return { blocked: false, status: "skipped", reason: "endpoint MKAuth nao configurado" };
  }

  const started = Date.now();
  const controller = new AbortController();
  const timeoutMs = Number(input.settings["mkauth.timeoutMs"] || 8000);
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const credential = input.settings["mkauth.credentialId"] ? await getCredential(input.settings["mkauth.credentialId"]) : null;
    const secrets = await credentialSecrets(credential);
    const headers: Record<string, string> = { "User-Agent": "HubISP-CDNTV-MKAuth/1.0" };
    if (secrets.token) headers.Authorization = `Bearer ${secrets.token}`;
    if (secrets.key) headers["X-API-Key"] = secrets.key;
    if (secrets.secret) headers["X-API-Secret"] = secrets.secret;

    const base = input.settings["mkauth.host"] || "http://45.184.112.245";
    const url = new URL(endpoint, base);
    for (const [key, value] of Object.entries({ ...input.params, login: input.login, username: input.login })) url.searchParams.set(key, value);
    const response = await fetch(url, { method: input.settings["mkauth.method"] || "GET", headers, signal: controller.signal });
    const body = (await response.text()).slice(0, 4000);
    const responseMs = Date.now() - started;
    const blocked = isBlocked(body, input.settings);
    const status = blocked ? "blocked" : response.ok ? "allowed" : applyOfflinePolicy(input.settings);
    const reason = blocked ? "atraso/bloqueio no MKAuth" : response.ok ? "cliente liberado no MKAuth" : `MKAuth HTTP ${response.status}`;
    await saveMkauthCache(cacheKey, input.login, status, blocked, reason, body, Number(input.settings["mkauth.cacheTtlSeconds"] || 120));
    await logMkauth(input, { status: blocked ? "blocked" : response.ok ? "allowed" : "offline", rule: "remote", httpStatus: response.status, responseMs, body, error: response.ok ? undefined : reason });
    return { blocked: status === "blocked", status, reason };
  } catch (error) {
    const policy = applyOfflinePolicy(input.settings);
    const message = error instanceof Error ? error.message : "erro MKAuth";
    await logMkauth(input, { status: "error", rule: "exception", responseMs: Date.now() - started, error: message });
    return { blocked: policy === "blocked", status: policy, reason: `MKAuth indisponivel: ${message}` };
  } finally {
    clearTimeout(timeout);
  }
}

function isBlocked(body: string, settings: MkauthSettings) {
  const text = body.toLowerCase();
  const blockOverdue = settings["mkauth.blockOnOverdue"] !== "false";
  const blockBlocked = settings["mkauth.blockOnBlocked"] !== "false";
  return (blockOverdue && /atras|vencid|inadimpl|overdue|delinquent/.test(text)) ||
    (blockBlocked && /bloquead|blocked|suspend|suspens/.test(text));
}

function applyOfflinePolicy(settings: MkauthSettings) {
  const policy = settings["mkauth.offlinePolicy"] || "allow";
  return policy === "block" ? "blocked" : "allowed";
}

async function saveMkauthCache(cacheKey: string, login: string, status: string, blocked: boolean, reason: string, body: string, ttl: number) {
  await query(
    `INSERT INTO mkauth_client_status_cache(cache_key, login, status, blocked, reason, response_body, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,now()+($7::text || ' seconds')::interval)
     ON CONFLICT (cache_key) DO UPDATE SET status=EXCLUDED.status, blocked=EXCLUDED.blocked, reason=EXCLUDED.reason,
     response_body=EXCLUDED.response_body, expires_at=EXCLUDED.expires_at, created_at=now()`,
    [cacheKey, login, status, blocked, reason, body, ttl]
  );
}

async function logMkauth(input: { requestId: string; login: string; ip?: string }, result: { status: string; rule: string; httpStatus?: number; responseMs?: number; body?: string; error?: string }) {
  await query(
    `INSERT INTO mkauth_check_logs(request_id, login, client_ip, status, rule, http_status, response_ms, response_body, error_message)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [input.requestId, input.login || null, input.ip || null, result.status, result.rule, result.httpStatus || null, result.responseMs || null, result.body || null, result.error || null]
  );
}
