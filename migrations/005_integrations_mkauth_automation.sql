CREATE TABLE IF NOT EXISTS integration_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  integration_key TEXT,
  key_encrypted TEXT,
  token_encrypted TEXT,
  secret_encrypted TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_integration_credentials_active ON integration_credentials(active, name);

CREATE TABLE IF NOT EXISTS mkauth_client_status_cache (
  cache_key TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  status TEXT NOT NULL,
  blocked BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT,
  response_body TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mkauth_cache_expires ON mkauth_client_status_cache(expires_at);

CREATE TABLE IF NOT EXISTS mkauth_check_logs (
  id BIGSERIAL PRIMARY KEY,
  request_id UUID NOT NULL,
  login TEXT,
  client_ip TEXT,
  status TEXT NOT NULL CHECK (status IN ('allowed', 'blocked', 'offline', 'skipped', 'error')),
  rule TEXT NOT NULL DEFAULT 'disabled',
  http_status INTEGER,
  response_ms INTEGER,
  response_body TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mkauth_logs_created ON mkauth_check_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mkauth_logs_login ON mkauth_check_logs(login, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mkauth_logs_status ON mkauth_check_logs(status, created_at DESC);

ALTER TABLE cdntv_auth_logs ADD COLUMN IF NOT EXISTS credential_id UUID REFERENCES integration_credentials(id) ON DELETE SET NULL;
ALTER TABLE cdntv_auth_logs ADD COLUMN IF NOT EXISTS credential_name TEXT;
ALTER TABLE cdntv_auth_logs ADD COLUMN IF NOT EXISTS decision_reason TEXT;

CREATE TABLE IF NOT EXISTS disabled_channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('suggested', 'disabled', 'reactivated')),
  reason TEXT NOT NULL,
  unstable_seconds INTEGER NOT NULL DEFAULT 0,
  occurrences INTEGER NOT NULL DEFAULT 0,
  action_mode TEXT NOT NULL CHECK (action_mode IN ('alert_only', 'suggest', 'disable')) DEFAULT 'suggest',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reactivated_at TIMESTAMPTZ,
  UNIQUE(channel_id, status)
);

CREATE INDEX IF NOT EXISTS idx_disabled_channels_status ON disabled_channels(status, created_at DESC);

INSERT INTO cdntv_proxy_settings(key, value) VALUES
  ('mkauth.enabled', 'false'),
  ('mkauth.host', 'http://45.184.112.245'),
  ('mkauth.endpoint', ''),
  ('mkauth.method', 'GET'),
  ('mkauth.timeoutMs', '8000'),
  ('mkauth.credentialId', ''),
  ('mkauth.cacheTtlSeconds', '120'),
  ('mkauth.offlinePolicy', 'allow'),
  ('mkauth.blockOnOverdue', 'true'),
  ('mkauth.blockOnBlocked', 'true'),
  ('channelAuto.enabled', 'false'),
  ('channelAuto.minUnstableMinutes', '30'),
  ('channelAuto.occurrences', '3'),
  ('channelAuto.mode', 'suggest'),
  ('channelAuto.notifyBeforeDisable', 'true')
ON CONFLICT (key) DO NOTHING;
