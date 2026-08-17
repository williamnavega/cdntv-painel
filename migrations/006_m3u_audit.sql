CREATE TABLE IF NOT EXISTS m3u_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  provider_name TEXT,
  source_url TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  channel_count INTEGER,
  last_status TEXT,
  last_checked_at TIMESTAMPTZ,
  last_error TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_m3u_links_active ON m3u_links(active, name);
CREATE INDEX IF NOT EXISTS idx_m3u_links_checked ON m3u_links(last_checked_at DESC);
