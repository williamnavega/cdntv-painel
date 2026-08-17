CREATE TABLE IF NOT EXISTS channel_alert_rules (
  channel_id UUID PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  min_problem_seconds INTEGER,
  min_recovery_seconds INTEGER,
  cooldown_minutes INTEGER,
  max_alerts_per_hour INTEGER,
  max_alerts_per_day INTEGER,
  muted BOOLEAN NOT NULL DEFAULT FALSE,
  watch BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_at TIMESTAMPTZ,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_channel_alert_rules_muted ON channel_alert_rules(muted);
CREATE INDEX IF NOT EXISTS idx_channel_alert_rules_watch ON channel_alert_rules(watch);

INSERT INTO app_settings(key, value, encrypted)
VALUES
  ('alerts.maxPerChannelDay', '3', false),
  ('alerts.recurringFallsPerHour', '3', false),
  ('alerts.recurringFallsPerDay', '5', false),
  ('alerts.recurringCooldownHours', '6', false),
  ('alerts.summaryEnabled', 'true', false),
  ('alerts.summaryIntervalHours', '6', false),
  ('alerts.groupThreshold', '5', false),
  ('alerts.silentHoursStart', '', false),
  ('alerts.silentHoursEnd', '', false)
ON CONFLICT (key) DO NOTHING;
