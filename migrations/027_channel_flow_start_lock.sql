INSERT INTO app_settings(key, value, encrypted) VALUES
  ('cdn.channelStart.disabled', 'true', false),
  ('cdn.autoRestart.enabled', 'false', false)
ON CONFLICT (key) DO UPDATE SET
  value = EXCLUDED.value,
  encrypted = false,
  updated_at = now();
