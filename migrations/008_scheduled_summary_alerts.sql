INSERT INTO app_settings(key, value, encrypted)
VALUES
  ('alerts.summaryTime1', '12:00', false),
  ('alerts.summaryTime2', '00:00', false),
  ('alerts.summarySendIfEmpty', 'false', false),
  ('alerts.summaryLimitMode', 'top10', false),
  ('alerts.summaryMaxChannels', '10', false),
  ('alerts.sendRecovery', 'true', false)
ON CONFLICT (key) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_audit_action_slot ON audit_logs(action, ((metadata->>'slotKey')));
