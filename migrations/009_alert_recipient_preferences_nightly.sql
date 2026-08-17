ALTER TABLE alert_recipients
  ADD COLUMN IF NOT EXISTS alert_individual BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS alert_summary BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS alert_nightly BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS alert_automation BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS quiet_start TEXT,
  ADD COLUMN IF NOT EXISTS quiet_end TEXT,
  ADD COLUMN IF NOT EXISTS notes TEXT;

INSERT INTO app_settings(key, value, encrypted) VALUES
  ('alerts.nightlyEnabled', 'true', false),
  ('alerts.nightlyTime', '23:55', false),
  ('alerts.nightlyTopChannels', '10', false),
  ('alerts.nightlyTopVod', '10', false)
ON CONFLICT (key) DO NOTHING;
