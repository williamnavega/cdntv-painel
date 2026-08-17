UPDATE app_settings
SET encrypted=false
WHERE key='email.smtpPass' AND coalesce(value, '') = '';
