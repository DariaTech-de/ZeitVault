-- ZeitVault (E-01/E-02/E-03): Urlaubs-Stammdaten.
-- employees: Ein-/Austritt fuer die Zwoelftelung (Paragraf 5 BUrlG).
ALTER TABLE employees ADD COLUMN IF NOT EXISTS hired_at date;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS left_at date;

-- Wochenverteilung (Arbeitstage je Woche) mit Gueltigkeit + vertraglicher
-- Urlaubsbasis in WERKTAGEN (Mo-Sa, >= 24 nach Paragraf 3 BUrlG).
CREATE TABLE IF NOT EXISTS employee_vacation_profiles (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         varchar(64) NOT NULL,
  employee_id       uuid NOT NULL,
  valid_from        date NOT NULL,
  valid_to          date,
  workdays_per_week integer NOT NULL CHECK (workdays_per_week BETWEEN 1 AND 6),
  base_werktage     integer NOT NULL DEFAULT 24 CHECK (base_werktage >= 24),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS employee_vacation_profiles_tenant_idx
  ON employee_vacation_profiles (tenant_id, employee_id, valid_from);
ALTER TABLE employee_vacation_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_vacation_profiles FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_vacation_profiles_tenant_isolation ON employee_vacation_profiles;
CREATE POLICY employee_vacation_profiles_tenant_isolation ON employee_vacation_profiles
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- E-03: konfigurierbarer Uebertragsstichtag (Paragraf 7 Abs. 3 BUrlG,
-- Default 31.03.) je Mandant.
CREATE TABLE IF NOT EXISTS vacation_settings (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          varchar(64) NOT NULL UNIQUE,
  carryover_deadline varchar(5) NOT NULL DEFAULT '03-31'
    CHECK (carryover_deadline ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE vacation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE vacation_settings FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vacation_settings_tenant_isolation ON vacation_settings;
CREATE POLICY vacation_settings_tenant_isolation ON vacation_settings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
