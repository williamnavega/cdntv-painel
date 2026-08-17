import { randomUUID, createHash } from "node:crypto";
import { query } from "../db/pool.js";
import { decryptSecret, encryptSecret } from "../utils/crypto.js";
import { checkMkauthClient } from "./mkauth.service.js";

export type Provider = {
  id: string;
  name: string;
  api_url: string;
  integration_type: "SGP" | "Hubsoft" | "Technobox" | "Generico";
  priority: number;
  active: boolean;
  method: "GET" | "POST";
  timeout_ms: number;
  token_encrypted: string | null;
  custom_headers: Record<string, string>;
  circuit_open_until: string | null;
};

export type ProxyResult = {
  status: number;
  body: string;
  requestId: string;
};

const positiveStatuses = new Set([200]);
const negativeStatuses = new Set([401, 403, 404]);

export async function proxyCdntvAuth(input: {
  method: "GET" | "POST";
  params: Record<string, string>;
  ip?: string;
}) {
  const requestId = randomUUID();
  const login = input.params.username || input.params.login || input.params.email || input.params.cpf || input.params.cnpj || "";
  const settings = await proxySettings();
  const cacheKey = cacheHash(input.params);
  const mkauth = await checkMkauthClient({ requestId, login, params: input.params, ip: input.ip, settings });
  if (mkauth.blocked) {
    await saveCache(cacheKey, 401, "", Number(settings.cacheTtlSeconds || 60), settings.cacheEnabled === "true");
    return { status: 401, body: "", requestId } satisfies ProxyResult;
  }
  if (settings.cacheEnabled === "true") {
    const cached = await query<{ http_status: number; response_body: string | null }>(
      "SELECT http_status, response_body FROM cdntv_auth_cache WHERE cache_key=$1 AND expires_at > now()",
      [cacheKey]
    );
    if (cached.rowCount) return { status: cached.rows[0].http_status, body: cached.rows[0].response_body || "", requestId };
  }

  const providers = await listActiveProviders();
  const started = Date.now();
  let attemptOrder = 0;

  for (const provider of providers) {
    attemptOrder += 1;
    if (provider.circuit_open_until && new Date(provider.circuit_open_until).getTime() > Date.now()) {
      await logAttempt({ requestId, provider, login, ip: input.ip, method: input.method, params: input.params, attemptOrder, status: "skipped", error: "circuit breaker aberto" });
      continue;
    }
    if (Date.now() - started > Number(settings.globalTimeoutMs || 20000)) break;

    const result = await callProvider(provider, input.params);
    await logAttempt({ requestId, provider, login, ip: input.ip, method: input.method, params: input.params, attemptOrder, ...result });
    await updateProviderHealth(provider.id, result);

    if (positiveStatuses.has(result.httpStatus || 0) && isValidPositiveResponse(result.body)) {
      await saveCache(cacheKey, 200, result.body, Number(settings.cacheTtlSeconds || 60), settings.cacheEnabled === "true");
      return { status: 200, body: result.body, requestId } satisfies ProxyResult;
    }
  }

  await saveCache(cacheKey, 401, "", Number(settings.cacheTtlSeconds || 60), settings.cacheEnabled === "true");
  return { status: 401, body: "", requestId } satisfies ProxyResult;
}

async function callProvider(provider: Provider, params: Record<string, string>) {
  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), provider.timeout_ms);
  try {
    const headers: Record<string, string> = { "User-Agent": "HubISP-CDNTV-Proxy/1.0", ...provider.custom_headers };
    if (provider.token_encrypted) headers.Authorization = headers.Authorization || `Bearer ${decryptSecret(provider.token_encrypted)}`;
    let url = provider.api_url;
    const init: RequestInit = { method: provider.method, headers, signal: controller.signal };
    if (provider.method === "GET") {
      const sep = url.includes("?") ? "&" : "?";
      url = `${url}${sep}${new URLSearchParams(params).toString()}`;
    } else {
      headers["Content-Type"] = headers["Content-Type"] || "application/x-www-form-urlencoded";
      init.body = new URLSearchParams(params);
    }
    const response = await fetch(url, init);
    const body = (await response.text()).trim();
    const responseMs = Date.now() - started;
    const status = positiveStatuses.has(response.status) && isValidPositiveResponse(body)
      ? "authorized"
      : negativeStatuses.has(response.status) ? "denied" : response.ok ? "invalid_response" : "http_error";
    return { status, httpStatus: response.status, responseMs, body: body.slice(0, 4000), found: status === "authorized" };
  } catch (error) {
    const responseMs = Date.now() - started;
    const aborted = error instanceof Error && error.name === "AbortError";
    return { status: aborted ? "timeout" : "error", responseMs, body: "", error: error instanceof Error ? error.message : "erro desconhecido", found: false };
  } finally {
    clearTimeout(timeout);
  }
}

function isValidPositiveResponse(body: string) {
  return body.length < 2000 && !/<html|error processing|exception|trace/i.test(body);
}

async function listActiveProviders() {
  const result = await query<Provider>(
    "SELECT * FROM cdntv_providers WHERE active=true ORDER BY priority ASC, name ASC"
  );
  return result.rows.map((row) => ({ ...row, custom_headers: row.custom_headers || {} }));
}

export async function proxySettings() {
  const result = await query<{ key: string; value: string }>("SELECT key, value FROM cdntv_proxy_settings");
  return Object.fromEntries(result.rows.map((row) => [row.key, row.value]));
}

export async function upsertProvider(data: {
  id?: string;
  name: string;
  apiUrl: string;
  integrationType: Provider["integration_type"];
  priority: number;
  active: boolean;
  method: Provider["method"];
  timeoutMs: number;
  token?: string;
  customHeaders?: Record<string, string>;
  notes?: string;
}) {
  const tokenEncrypted = data.token ? encryptSecret(data.token) : null;
  if (data.id) {
    const provider = await query(
      `UPDATE cdntv_providers SET name=$2, api_url=$3, integration_type=$4, priority=$5, active=$6, method=$7, timeout_ms=$8,
       token_encrypted=COALESCE($9, token_encrypted), custom_headers=$10, notes=$11, updated_at=now()
       WHERE id=$1 RETURNING id`,
      [data.id, data.name, data.apiUrl, data.integrationType, data.priority, data.active, data.method, data.timeoutMs, tokenEncrypted, JSON.stringify(data.customHeaders || {}), data.notes || null]
    );
    return provider.rows[0];
  }
  const provider = await query(
    `INSERT INTO cdntv_providers(name, api_url, integration_type, priority, active, method, timeout_ms, token_encrypted, custom_headers, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [data.name, data.apiUrl, data.integrationType, data.priority, data.active, data.method, data.timeoutMs, tokenEncrypted, JSON.stringify(data.customHeaders || {}), data.notes || null]
  );
  return provider.rows[0];
}

export async function testProvider(id: string, params: Record<string, string>) {
  const result = await query<Provider>("SELECT * FROM cdntv_providers WHERE id=$1", [id]);
  const provider = result.rows[0];
  if (!provider) throw new Error("Provedor nao encontrado");
  const test = await callProvider({ ...provider, custom_headers: provider.custom_headers || {} }, params);
  await updateProviderHealth(provider.id, test);
  return test;
}

async function updateProviderHealth(providerId: string, result: { status: string; responseMs?: number; body?: string; error?: string }) {
  const failure = ["timeout", "http_error", "error"].includes(result.status);
  await query(
    `UPDATE cdntv_providers SET last_checked_at=now(), last_status=$2, last_result=$3, last_response_ms=$4,
     failure_count=CASE WHEN $5 THEN failure_count + 1 ELSE 0 END,
     circuit_open_until=CASE WHEN $5 AND failure_count + 1 >= 5 THEN now() + interval '5 minutes' ELSE circuit_open_until END,
     updated_at=now() WHERE id=$1`,
    [providerId, failure ? "offline" : result.status === "invalid_response" ? "unstable" : "online", result.error || result.body || result.status, result.responseMs || null, failure]
  );
}

async function logAttempt(input: {
  requestId: string;
  provider: Provider;
  login: string;
  ip?: string;
  method: string;
  params: Record<string, string>;
  attemptOrder: number;
  status: string;
  httpStatus?: number;
  responseMs?: number;
  body?: string;
  error?: string;
  found?: boolean;
}) {
  await query(
    `INSERT INTO cdntv_auth_logs(request_id, provider_id, provider_name, login, client_ip, method, request_params, attempt_order, status, http_status, response_ms, response_body, error_message, found)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [input.requestId, input.provider.id, input.provider.name, input.login, input.ip || null, input.method, JSON.stringify(sanitizeParams(input.params)), input.attemptOrder, input.status, input.httpStatus || null, input.responseMs || null, input.body || null, input.error || null, Boolean(input.found)]
  );
}

function sanitizeParams(params: Record<string, string>) {
  return Object.fromEntries(Object.entries(params).map(([key, value]) => [/pass|senha|token|key/i.test(key) ? [key, "***"] : [key, value]]));
}

function cacheHash(params: Record<string, string>) {
  return createHash("sha256").update(JSON.stringify(Object.entries(params).sort())).digest("hex");
}

async function saveCache(key: string, status: number, body: string, ttl: number, enabled: boolean) {
  if (!enabled) return;
  await query(
    `INSERT INTO cdntv_auth_cache(cache_key, http_status, response_body, expires_at) VALUES ($1,$2,$3,now()+($4::text || ' seconds')::interval)
     ON CONFLICT (cache_key) DO UPDATE SET http_status=EXCLUDED.http_status, response_body=EXCLUDED.response_body, expires_at=EXCLUDED.expires_at, created_at=now()`,
    [key, status, body, ttl]
  );
}
