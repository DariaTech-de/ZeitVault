-- ZeitVault (E-04): Versandnachweis der Hinweis-/Aufforderungspflicht
-- (Mitwirkungsobliegenheit, BAG/EuGH). REVISIONSSICHER: append-only auf
-- DB-Ebene (UPDATE/DELETE verboten); ohne Nachweis kein Verfall.
CREATE TABLE IF NOT EXISTS vacation_notices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   varchar(64) NOT NULL,
  employee_id uuid NOT NULL,
  -- Urlaubsjahr, auf dessen Resturlaub sich der Hinweis bezieht.
  year        integer NOT NULL,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  recipient   varchar(300) NOT NULL,
  content     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vacation_notices_tenant_idx
  ON vacation_notices (tenant_id, employee_id, year);
ALTER TABLE vacation_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE vacation_notices FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vacation_notices_tenant_isolation ON vacation_notices;
CREATE POLICY vacation_notices_tenant_isolation ON vacation_notices
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

DROP TRIGGER IF EXISTS vacation_notices_no_mutation ON vacation_notices;
CREATE TRIGGER vacation_notices_no_mutation
  BEFORE UPDATE OR DELETE ON vacation_notices
  FOR EACH ROW EXECUTE FUNCTION zeitvault_append_only();
