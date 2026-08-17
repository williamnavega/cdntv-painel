INSERT INTO app_settings(key, value, encrypted)
VALUES ('cdn.organizationName', 'Main Org.', false)
ON CONFLICT (key) DO UPDATE SET value='Main Org.', encrypted=false, updated_at=now();
