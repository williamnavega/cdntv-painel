CREATE TABLE IF NOT EXISTS user_password_reset_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'used', 'expired')) DEFAULT 'pending',
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  ip TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_user_created ON user_password_reset_tokens(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_password_reset_status_expires ON user_password_reset_tokens(status, expires_at);

CREATE TABLE IF NOT EXISTS user_registration_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  password_hash TEXT,
  requested_role TEXT NOT NULL CHECK (requested_role IN ('operator', 'viewer')) DEFAULT 'viewer',
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')) DEFAULT 'pending',
  admin_notes TEXT,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_registration_requests_status_created ON user_registration_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_registration_requests_email_status ON user_registration_requests(email, status);
CREATE INDEX IF NOT EXISTS idx_registration_requests_phone_status ON user_registration_requests(phone, status);

INSERT INTO app_settings(key, value, encrypted) VALUES
  ('email.enabled', 'false', false),
  ('email.smtpHost', '', false),
  ('email.smtpPort', '587', false),
  ('email.smtpSecure', 'false', false),
  ('email.smtpUser', '', false),
  ('email.smtpPass', '', false),
  ('email.from', '', false),
  ('email.adminNotify', '', false),
  ('email.resetTokenMinutes', '30', false)
ON CONFLICT (key) DO NOTHING;
