-- J-03: SCIM-Provisioning (Entra ID / AD). Mandantengebundene
-- SCIM-Bearer-Tokens (nur als SHA-256-Hash gespeichert; der Mandant steht
-- im Token selbst, damit der Auth-Lookup unter aktiver RLS laeuft) und
-- die Entra-Korrelations-ID am Mitarbeiter.
CREATE TABLE IF NOT EXISTS scim_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(64) NOT NULL,
  label varchar(200) NOT NULL,
  token_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS scim_tokens_tenant_idx ON scim_tokens (tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS scim_tokens_tenant_hash_uq ON scim_tokens (tenant_id, token_hash);

ALTER TABLE scim_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE scim_tokens FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scim_tokens_tenant_isolation ON scim_tokens;
CREATE POLICY scim_tokens_tenant_isolation ON scim_tokens
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE employees ADD COLUMN IF NOT EXISTS scim_external_id varchar(128);
