ALTER TABLE cdn_organizer_jobs DROP CONSTRAINT IF EXISTS cdn_organizer_jobs_type_check;

ALTER TABLE cdn_organizer_jobs
  ADD CONSTRAINT cdn_organizer_jobs_type_check
  CHECK (type IN ('sort_numbers_az', 'sort_numbers_priority', 'sort_numbers_smart', 'sync_categories'));

CREATE TABLE IF NOT EXISTS channel_audience_samples (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_external_id TEXT,
  channel_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  connections INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'prometheus',
  collected_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_channel_audience_samples_collected_at ON channel_audience_samples(collected_at DESC);
CREATE INDEX IF NOT EXISTS idx_channel_audience_samples_normalized_name ON channel_audience_samples(normalized_name, collected_at DESC);
CREATE INDEX IF NOT EXISTS idx_channel_audience_samples_external_id ON channel_audience_samples(channel_external_id, collected_at DESC);
