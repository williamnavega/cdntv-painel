CREATE TABLE IF NOT EXISTS cdn_channel_restart_runs (
  id BIGSERIAL PRIMARY KEY,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual')),
  scheduled_date DATE,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  channel_count INTEGER NOT NULL DEFAULT 0,
  response_status INTEGER,
  error_message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cdn_channel_restart_runs_scheduled_day
  ON cdn_channel_restart_runs(scheduled_date)
  WHERE trigger_type = 'scheduled';

CREATE INDEX IF NOT EXISTS idx_cdn_channel_restart_runs_started
  ON cdn_channel_restart_runs(started_at DESC);

INSERT INTO app_settings(key, value, encrypted) VALUES
  ('cdn.autoRestart.enabled', 'true', false),
  ('cdn.autoRestart.time', '04:00', false),
  ('cdn.autoRestart.timezone', 'America/Bahia', false),
  ('cdn.autoRestart.windowMinutes', '90', false)
ON CONFLICT (key) DO NOTHING;
