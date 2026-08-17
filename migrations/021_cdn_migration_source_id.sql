ALTER TABLE cdn_migration_jobs
  ADD COLUMN IF NOT EXISTS source_id UUID REFERENCES cdn_destinations(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_cdn_migration_jobs_source ON cdn_migration_jobs(source_id, created_at DESC);
