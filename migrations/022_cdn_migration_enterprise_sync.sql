ALTER TABLE cdn_migration_jobs
  ADD COLUMN IF NOT EXISTS category_create_items INTEGER NOT NULL DEFAULT 0;

ALTER TABLE cdn_migration_items
  ADD COLUMN IF NOT EXISTS source_number INTEGER,
  ADD COLUMN IF NOT EXISTS source_logo_url TEXT,
  ADD COLUMN IF NOT EXISTS destination_stream_url TEXT,
  ADD COLUMN IF NOT EXISTS stream_diff BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS technical JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS cdn_channel_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id UUID REFERENCES cdn_destinations(id) ON DELETE SET NULL,
  source_key TEXT NOT NULL DEFAULT 'current',
  source_name TEXT NOT NULL,
  source_external_id TEXT NOT NULL,
  source_channel_name TEXT NOT NULL,
  destination_id UUID NOT NULL REFERENCES cdn_destinations(id) ON DELETE CASCADE,
  destination_external_id TEXT NOT NULL,
  destination_channel_name TEXT NOT NULL,
  last_job_id UUID REFERENCES cdn_migration_jobs(id) ON DELETE SET NULL,
  last_action TEXT NOT NULL,
  last_stream_url TEXT,
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(source_key, source_external_id, destination_id)
);

CREATE INDEX IF NOT EXISTS idx_cdn_channel_links_destination ON cdn_channel_links(destination_id, destination_external_id);
