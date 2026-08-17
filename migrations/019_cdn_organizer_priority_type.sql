ALTER TABLE cdn_organizer_jobs DROP CONSTRAINT IF EXISTS cdn_organizer_jobs_type_check;

ALTER TABLE cdn_organizer_jobs
  ADD CONSTRAINT cdn_organizer_jobs_type_check
  CHECK (type IN ('sort_numbers_az', 'sort_numbers_priority', 'sync_categories'));
