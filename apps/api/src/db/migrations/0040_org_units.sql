-- ZeitVault (I-02): Organisationseinheiten als eigene Entitaet; Mitarbeitende
-- sind optional einer Einheit zugeordnet. Reports (ArbZG-Verstoesse) filtern
-- nach Zeitraum, Organisationseinheit und Verstossart.
CREATE TABLE IF NOT EXISTS org_units (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  varchar(64) NOT NULL,
  name       varchar(200) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
ALTER TABLE org_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_units FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_units_tenant_isolation ON org_units;
CREATE POLICY org_units_tenant_isolation ON org_units
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE employees ADD COLUMN IF NOT EXISTS org_unit_id uuid REFERENCES org_units(id);
