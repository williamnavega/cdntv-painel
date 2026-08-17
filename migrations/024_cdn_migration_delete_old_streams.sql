ALTER TABLE cdn_migration_items
  ADD COLUMN IF NOT EXISTS old_streams_deleted JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS old_streams_delete_status TEXT NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS old_streams_delete_error TEXT;

CREATE INDEX IF NOT EXISTS idx_cdn_migration_items_old_stream_delete
  ON cdn_migration_items(job_id, old_streams_delete_status);
