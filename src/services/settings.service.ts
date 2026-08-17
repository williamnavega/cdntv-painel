import { query } from "../db/pool.js";
import { decryptSecret, encryptSecret } from "../utils/crypto.js";

export type SettingsMap = Record<string, string>;

export async function setSetting(key: string, value: string, encrypted = false) {
  const stored = encrypted ? encryptSecret(value) : value;
  await query(
    `INSERT INTO app_settings(key, value, encrypted, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, encrypted = EXCLUDED.encrypted, updated_at = now()`,
    [key, stored, encrypted]
  );
}

export async function getSettings(keys?: string[]) {
  const result = keys?.length
    ? await query<{ key: string; value: string; encrypted: boolean }>("SELECT key, value, encrypted FROM app_settings WHERE key = ANY($1)", [keys])
    : await query<{ key: string; value: string; encrypted: boolean }>("SELECT key, value, encrypted FROM app_settings");
  return Object.fromEntries(result.rows.map((row) => [row.key, row.encrypted ? decryptSecret(row.value) : row.value])) as SettingsMap;
}

export async function getPublicSettings() {
  const result = await query<{ key: string; value: string; encrypted: boolean; updated_at: string }>(
    "SELECT key, value, encrypted, updated_at FROM app_settings ORDER BY key"
  );
  return result.rows.map((row) => ({
    key: row.key,
    value: row.encrypted ? "********" : row.value,
    encrypted: row.encrypted,
    updatedAt: row.updated_at
  }));
}
