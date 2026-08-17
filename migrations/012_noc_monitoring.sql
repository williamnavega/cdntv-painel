CREATE TABLE IF NOT EXISTS maintenance_windows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'channel')),
  channel_id UUID REFERENCES channels(id) ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_maintenance_active_time ON maintenance_windows(active, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_maintenance_channel_time ON maintenance_windows(channel_id, starts_at, ends_at);

INSERT INTO app_settings(key, value, encrypted) VALUES
  ('noc.watchdogMaxDelayMinutes', '5', false),
  ('noc.massOutageThreshold', '10', false),
  ('noc.bitrateDropPercent', '60', false),
  ('noc.streamProbeEnabled', 'false', false),
  ('noc.streamProbeLimit', '10', false)
ON CONFLICT (key) DO NOTHING;
