-- ZeitVault (E-07): Eigene Abwesenheitsarten fuer Mutterschutz, Elternzeit,
-- Pflegezeit und Beschaeftigungsverbot; je Art konfigurierbare Flags
-- reduces_vacation / paid / sv_relevant (Defaults im Code dokumentiert,
-- packages/domain/src/absence/type-policy.ts). RLS aktiv (Kern-Invariante 3).
ALTER TYPE absence_type ADD VALUE IF NOT EXISTS 'maternity_protection';
ALTER TYPE absence_type ADD VALUE IF NOT EXISTS 'parental_leave';
ALTER TYPE absence_type ADD VALUE IF NOT EXISTS 'care_leave';
ALTER TYPE absence_type ADD VALUE IF NOT EXISTS 'employment_ban';

CREATE TABLE IF NOT EXISTS absence_type_configs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        varchar(64) NOT NULL,
  type             absence_type NOT NULL,
  reduces_vacation boolean NOT NULL,
  paid             boolean NOT NULL,
  sv_relevant      boolean NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT absence_type_configs_tenant_type_uq UNIQUE (tenant_id, type)
);
CREATE INDEX IF NOT EXISTS absence_type_configs_tenant_idx ON absence_type_configs (tenant_id);
ALTER TABLE absence_type_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE absence_type_configs FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS absence_type_configs_tenant_isolation ON absence_type_configs;
CREATE POLICY absence_type_configs_tenant_isolation ON absence_type_configs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
