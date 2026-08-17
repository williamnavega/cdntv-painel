import { query } from "../db/pool.js";
import { decryptSecret, encryptSecret } from "../utils/crypto.js";

export type IntegrationCredential = {
  id: string;
  name: string;
  integration_key: string | null;
  key_encrypted: string | null;
  token_encrypted: string | null;
  secret_encrypted: string | null;
  active: boolean;
  notes: string | null;
  last_used_at: string | null;
  created_at: string;
};

export async function listCredentials() {
  const result = await query<IntegrationCredential>(
    "SELECT id, name, integration_key, active, notes, last_used_at, created_at FROM integration_credentials ORDER BY active DESC, name"
  );
  return result.rows;
}

export async function getCredential(id: string) {
  const result = await query<IntegrationCredential>("SELECT * FROM integration_credentials WHERE id=$1 AND active=true", [id]);
  return result.rows[0] || null;
}

export async function credentialSecrets(credential: IntegrationCredential | null) {
  if (!credential) return {};
  await query("UPDATE integration_credentials SET last_used_at=now() WHERE id=$1", [credential.id]);
  return {
    key: credential.key_encrypted ? decryptSecret(credential.key_encrypted) : "",
    token: credential.token_encrypted ? decryptSecret(credential.token_encrypted) : "",
    secret: credential.secret_encrypted ? decryptSecret(credential.secret_encrypted) : ""
  };
}

export async function upsertCredential(data: {
  id?: string;
  name: string;
  integrationKey?: string;
  key?: string;
  token?: string;
  secret?: string;
  active: boolean;
  notes?: string;
}) {
  const keyEncrypted = data.key ? encryptSecret(data.key) : null;
  const tokenEncrypted = data.token ? encryptSecret(data.token) : null;
  const secretEncrypted = data.secret ? encryptSecret(data.secret) : null;
  if (data.id) {
    const updated = await query(
      `UPDATE integration_credentials SET name=$2, integration_key=$3,
       key_encrypted=COALESCE($4,key_encrypted), token_encrypted=COALESCE($5,token_encrypted), secret_encrypted=COALESCE($6,secret_encrypted),
       active=$7, notes=$8, updated_at=now()
       WHERE id=$1 RETURNING id, name, integration_key, active, notes, last_used_at, created_at`,
      [data.id, data.name, data.integrationKey || null, keyEncrypted, tokenEncrypted, secretEncrypted, data.active, data.notes || null]
    );
    return updated.rows[0];
  }
  const inserted = await query(
    `INSERT INTO integration_credentials(name, integration_key, key_encrypted, token_encrypted, secret_encrypted, active, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, name, integration_key, active, notes, last_used_at, created_at`,
    [data.name, data.integrationKey || null, keyEncrypted, tokenEncrypted, secretEncrypted, data.active, data.notes || null]
  );
  return inserted.rows[0];
}
