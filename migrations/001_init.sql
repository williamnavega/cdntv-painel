CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  encrypted BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id TEXT NOT NULL UNIQUE,
  number INTEGER,
  name TEXT NOT NULL,
  content_type TEXT,
  current_status TEXT NOT NULL,
  normalized_status TEXT NOT NULL CHECK (normalized_status IN ('stable', 'unstable', 'offline', 'unknown')),
  bitrate_kbps INTEGER,
  runtime TEXT,
  logo_url TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL,
  last_changed_at TIMESTAMPTZ NOT NULL,
  unstable_since TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_channels_status ON channels(normalized_status);
CREATE INDEX IF NOT EXISTS idx_channels_last_seen ON channels(last_seen_at);

CREATE TABLE IF NOT EXISTS channel_samples (
  id BIGSERIAL PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  collected_at TIMESTAMPTZ NOT NULL,
  normalized_status TEXT NOT NULL CHECK (normalized_status IN ('stable', 'unstable', 'offline', 'unknown')),
  raw_status TEXT NOT NULL,
  bitrate_kbps INTEGER,
  runtime TEXT
);

CREATE INDEX IF NOT EXISTS idx_samples_collected ON channel_samples(collected_at);
CREATE INDEX IF NOT EXISTS idx_samples_channel_collected ON channel_samples(channel_id, collected_at DESC);

CREATE TABLE IF NOT EXISTS channel_events (
  id BIGSERIAL PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  alert_required BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_events_occurred ON channel_events(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_channel ON channel_events(channel_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS alert_deliveries (
  id BIGSERIAL PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  event_id BIGINT REFERENCES channel_events(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'skipped', 'failed')),
  reason TEXT,
  provider TEXT NOT NULL,
  destination TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  response JSONB
);

CREATE INDEX IF NOT EXISTS idx_alert_channel_sent ON alert_deliveries(channel_id, sent_at DESC);

CREATE TABLE IF NOT EXISTS collection_runs (
  id BIGSERIAL PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed')),
  total_channels INTEGER NOT NULL DEFAULT 0,
  stable_channels INTEGER NOT NULL DEFAULT 0,
  unstable_channels INTEGER NOT NULL DEFAULT 0,
  offline_channels INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_started ON collection_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS cdn_auth_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  package_name TEXT NOT NULL DEFAULT 'Total',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cdn_auth_users_active ON cdn_auth_users(active);

CREATE TABLE IF NOT EXISTS cdn_auth_logs (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  ip TEXT,
  method TEXT NOT NULL,
  result_status INTEGER NOT NULL,
  package_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cdn_auth_logs_created ON cdn_auth_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cdn_auth_logs_username ON cdn_auth_logs(username, created_at DESC);
