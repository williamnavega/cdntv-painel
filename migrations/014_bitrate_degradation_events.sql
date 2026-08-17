CREATE TABLE IF NOT EXISTS channel_bitrate_events (
  id BIGSERIAL PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL,
  recovered_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'recovered')),
  baseline_kbps INTEGER NOT NULL,
  current_kbps INTEGER NOT NULL,
  min_kbps INTEGER NOT NULL,
  drop_percent INTEGER NOT NULL,
  alert_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_bitrate_events_active
  ON channel_bitrate_events(channel_id)
  WHERE status='active';

CREATE INDEX IF NOT EXISTS idx_channel_bitrate_events_started
  ON channel_bitrate_events(started_at DESC);

CREATE INDEX IF NOT EXISTS idx_channel_bitrate_events_channel
  ON channel_bitrate_events(channel_id, started_at DESC);

INSERT INTO app_settings(key, value, encrypted) VALUES
  ('noc.bitrateDropMinSeconds', '120', false),
  ('noc.bitrateMinBaselineKbps', '300', false)
ON CONFLICT (key) DO NOTHING;
