CREATE TABLE IF NOT EXISTS cdn_destinations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  username TEXT NOT NULL,
  password_encrypted TEXT NOT NULL,
  origin_host TEXT NOT NULL DEFAULT '127.0.0.1',
  organization_name TEXT NOT NULL DEFAULT 'Main Org.',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  last_status TEXT,
  last_error TEXT,
  last_checked_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cdn_destinations_active ON cdn_destinations(active);

CREATE TABLE IF NOT EXISTS cdn_migration_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_name TEXT NOT NULL DEFAULT 'cdn_atual',
  destination_id UUID NOT NULL REFERENCES cdn_destinations(id) ON DELETE RESTRICT,
  mode TEXT NOT NULL CHECK (mode IN ('preview', 'apply')),
  status TEXT NOT NULL CHECK (status IN ('draft', 'applying', 'completed', 'partial', 'failed', 'cancelled')) DEFAULT 'draft',
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_items INTEGER NOT NULL DEFAULT 0,
  create_items INTEGER NOT NULL DEFAULT 0,
  update_items INTEGER NOT NULL DEFAULT 0,
  ignored_items INTEGER NOT NULL DEFAULT 0,
  applied_items INTEGER NOT NULL DEFAULT 0,
  failed_items INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cdn_migration_jobs_created ON cdn_migration_jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cdn_migration_jobs_destination ON cdn_migration_jobs(destination_id, created_at DESC);

CREATE TABLE IF NOT EXISTS cdn_migration_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES cdn_migration_jobs(id) ON DELETE CASCADE,
  source_channel_id UUID REFERENCES channels(id) ON DELETE SET NULL,
  source_external_id TEXT,
  source_name TEXT NOT NULL,
  source_status TEXT NOT NULL,
  source_group TEXT,
  source_stream_url TEXT NOT NULL,
  destination_channel_id TEXT,
  destination_name TEXT,
  destination_status TEXT,
  match_confidence INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'ignore')),
  selected BOOLEAN NOT NULL DEFAULT FALSE,
  apply_status TEXT NOT NULL CHECK (apply_status IN ('pending', 'applied', 'skipped', 'failed')) DEFAULT 'pending',
  old_streams JSONB,
  new_group TEXT,
  error_message TEXT,
  applied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cdn_migration_items_job ON cdn_migration_items(job_id);
CREATE INDEX IF NOT EXISTS idx_cdn_migration_items_apply ON cdn_migration_items(job_id, apply_status);
