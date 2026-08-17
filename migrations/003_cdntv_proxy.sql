CREATE TABLE IF NOT EXISTS cdntv_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  api_url TEXT NOT NULL,
  integration_type TEXT NOT NULL CHECK (integration_type IN ('SGP', 'Hubsoft', 'Technobox', 'Generico')),
  priority INTEGER NOT NULL DEFAULT 100,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  method TEXT NOT NULL CHECK (method IN ('GET', 'POST')) DEFAULT 'GET',
  timeout_ms INTEGER NOT NULL DEFAULT 8000,
  token_encrypted TEXT,
  custom_headers JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT,
  last_checked_at TIMESTAMPTZ,
  last_status TEXT CHECK (last_status IN ('online', 'unstable', 'offline')),
  last_result TEXT,
  last_response_ms INTEGER,
  failure_count INTEGER NOT NULL DEFAULT 0,
  circuit_open_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cdntv_providers_order ON cdntv_providers(active, priority, name);
CREATE INDEX IF NOT EXISTS idx_cdntv_providers_status ON cdntv_providers(last_status);

CREATE TABLE IF NOT EXISTS cdntv_auth_logs (
  id BIGSERIAL PRIMARY KEY,
  request_id UUID NOT NULL DEFAULT gen_random_uuid(),
  provider_id UUID REFERENCES cdntv_providers(id) ON DELETE SET NULL,
  provider_name TEXT,
  login TEXT,
  client_ip TEXT,
  method TEXT NOT NULL,
  request_params JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempt_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('authorized', 'denied', 'timeout', 'http_error', 'invalid_response', 'error', 'skipped')),
  http_status INTEGER,
  response_ms INTEGER,
  response_body TEXT,
  error_message TEXT,
  found BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cdntv_auth_logs_created ON cdntv_auth_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cdntv_auth_logs_login ON cdntv_auth_logs(login, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cdntv_auth_logs_provider ON cdntv_auth_logs(provider_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cdntv_auth_logs_status ON cdntv_auth_logs(status, created_at DESC);

CREATE TABLE IF NOT EXISTS cdntv_proxy_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO cdntv_proxy_settings(key, value) VALUES
  ('globalTimeoutMs', '20000'),
  ('retryCount', '0'),
  ('cacheEnabled', 'false'),
  ('cacheTtlSeconds', '60'),
  ('circuitBreakerFailures', '5'),
  ('circuitBreakerCooldownSeconds', '300'),
  ('logRetentionDays', '90')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS cdntv_auth_cache (
  cache_key TEXT PRIMARY KEY,
  http_status INTEGER NOT NULL,
  response_body TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cdntv_auth_cache_expires ON cdntv_auth_cache(expires_at);
