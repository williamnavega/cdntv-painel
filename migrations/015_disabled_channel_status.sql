ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_normalized_status_check;
ALTER TABLE channels
  ADD CONSTRAINT channels_normalized_status_check
  CHECK (normalized_status IN ('stable', 'unstable', 'offline', 'disabled', 'unknown'));

ALTER TABLE channel_samples DROP CONSTRAINT IF EXISTS channel_samples_normalized_status_check;
ALTER TABLE channel_samples
  ADD CONSTRAINT channel_samples_normalized_status_check
  CHECK (normalized_status IN ('stable', 'unstable', 'offline', 'disabled', 'unknown'));

UPDATE channels
SET normalized_status='disabled',
    unstable_since=NULL,
    updated_at=now()
WHERE current_status ~* 'deslig|disabled|manual';

UPDATE channel_samples
SET normalized_status='disabled'
WHERE raw_status ~* 'deslig|disabled|manual';
