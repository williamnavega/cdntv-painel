CREATE TABLE IF NOT EXISTS notification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_name TEXT NOT NULL DEFAULT 'cdn-tv-monitor',
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  customer_id TEXT,
  technician_id TEXT,
  related_entity_type TEXT,
  related_entity_id TEXT,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email', 'both')),
  type TEXT NOT NULL DEFAULT 'generic_alert',
  recipient TEXT NOT NULL,
  subject TEXT,
  message TEXT NOT NULL DEFAULT '',
  template_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'retrying', 'cancelled')) DEFAULT 'pending',
  provider TEXT NOT NULL,
  provider_message_id TEXT,
  provider_response JSONB,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  sent_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  next_retry_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notification_logs_status_retry ON notification_logs(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_notification_logs_user_created ON notification_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_logs_type_created ON notification_logs(type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_logs_channel_created ON notification_logs(channel, created_at DESC);

CREATE TABLE IF NOT EXISTS validation_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email', 'both')),
  recipient TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'used', 'expired', 'blocked')) DEFAULT 'pending',
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  blocked_until TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_validation_codes_user_purpose ON validation_codes(user_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_validation_codes_recipient_purpose ON validation_codes(recipient, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_validation_codes_status_expires ON validation_codes(status, expires_at);

CREATE TABLE IF NOT EXISTS notification_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email', 'both')),
  subject TEXT,
  body TEXT NOT NULL,
  html_body TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(key, channel)
);

INSERT INTO app_settings(key, value, encrypted) VALUES
  ('notifications.enabled', 'true', false),
  ('notifications.defaultChannel', 'whatsapp', false),
  ('notifications.emailFallback', 'true', false),
  ('notifications.maxAttempts', '3', false),
  ('notifications.retryIntervalMinutes', '5', false),
  ('validationCode.length', '6', false),
  ('validationCode.expirationMinutes', '10', false),
  ('validationCode.maxAttempts', '5', false),
  ('validationCode.blockMinutes', '15', false),
  ('email.bccDefault', '', false)
ON CONFLICT (key) DO NOTHING;
