CREATE TABLE IF NOT EXISTS m3u_bulk_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('add', 'replace')),
  source_url TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'applying', 'completed', 'partial', 'failed')) DEFAULT 'draft',
  total_items INTEGER NOT NULL DEFAULT 0,
  matched_items INTEGER NOT NULL DEFAULT 0,
  skipped_items INTEGER NOT NULL DEFAULT 0,
  applied_items INTEGER NOT NULL DEFAULT 0,
  failed_items INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_m3u_bulk_jobs_created ON m3u_bulk_jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_m3u_bulk_jobs_status ON m3u_bulk_jobs(status, created_at DESC);

CREATE TABLE IF NOT EXISTS m3u_bulk_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES m3u_bulk_jobs(id) ON DELETE CASCADE,
  channel_id UUID REFERENCES channels(id) ON DELETE SET NULL,
  channel_external_id TEXT,
  channel_name TEXT,
  m3u_name TEXT NOT NULL,
  m3u_tvg_id TEXT,
  new_uri TEXT NOT NULL,
  stream_type TEXT NOT NULL,
  group_code TEXT NOT NULL DEFAULT '1',
  match_status TEXT NOT NULL CHECK (match_status IN ('matched', 'not_found', 'skipped_offline', 'skipped_disabled')),
  match_score INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL CHECK (action IN ('add', 'replace', 'skip')),
  old_streams JSONB NOT NULL DEFAULT '[]'::jsonb,
  apply_status TEXT NOT NULL CHECK (apply_status IN ('pending', 'applied', 'failed', 'skipped')) DEFAULT 'pending',
  error_message TEXT,
  applied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_m3u_bulk_items_job ON m3u_bulk_items(job_id, match_status, apply_status);
CREATE INDEX IF NOT EXISTS idx_m3u_bulk_items_channel ON m3u_bulk_items(channel_id);
