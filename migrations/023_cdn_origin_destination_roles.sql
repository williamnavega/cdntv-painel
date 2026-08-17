ALTER TABLE cdn_destinations
  ADD COLUMN IF NOT EXISTS use_as_source BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS use_as_destination BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_cdn_destinations_source ON cdn_destinations(active, use_as_source);
CREATE INDEX IF NOT EXISTS idx_cdn_destinations_destination ON cdn_destinations(active, use_as_destination);
