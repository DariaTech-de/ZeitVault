-- ZeitVault (F-03, ADR-0020): Abrechnungsperiode mit Freigabekette
-- open -> employee_approved -> manager_approved -> frozen. Nach dem Freeze
-- sind Zeiteintraege des Zeitraums auf DB-EBENE gesperrt; der einzige
-- offene Pfad ist der dokumentierte Korrekturweg (speist die Retro-Logik,
-- F-04). Eine eingefrorene Periode wird nie wieder geoeffnet.
CREATE TABLE IF NOT EXISTS payroll_periods (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             varchar(64) NOT NULL,
  -- Kalendermonat 'YYYY-MM'.
  period                varchar(7) NOT NULL,
  status                varchar(32) NOT NULL DEFAULT 'open',
  employee_approved_at  timestamptz,
  employee_approved_by  varchar(128),
  manager_approved_at   timestamptz,
  manager_approved_by   varchar(128),
  frozen_at             timestamptz,
  frozen_by             varchar(128),
  -- E-09: dokumentierte Entscheidung, falls trotz offener Antraege
  -- eingefroren wurde (sonst blockieren offene Antraege den Freeze).
  open_items_decision   text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payroll_periods_period_format CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT payroll_periods_status_check CHECK (status IN
    ('open', 'employee_approved', 'manager_approved', 'frozen')),
  CONSTRAINT payroll_periods_tenant_period_uq UNIQUE (tenant_id, period)
);
CREATE INDEX IF NOT EXISTS payroll_periods_tenant_idx ON payroll_periods (tenant_id, period);
ALTER TABLE payroll_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_periods FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_periods_tenant_isolation ON payroll_periods;
CREATE POLICY payroll_periods_tenant_isolation ON payroll_periods
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- Eingefrorene Perioden sind unveraenderlich (kein Unfreeze, ADR-0020):
-- verbindlich exportierte Monate duerfen nie still neu bewertet werden.
CREATE OR REPLACE FUNCTION zeitvault_period_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'frozen' THEN
      RAISE EXCEPTION 'Periode % ist eingefroren und kann nicht geloescht werden (F-03).', OLD.period;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'frozen' THEN
    RAISE EXCEPTION 'Periode % ist eingefroren und unveraenderlich (F-03, ADR-0020).', OLD.period;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS payroll_periods_immutable ON payroll_periods;
CREATE TRIGGER payroll_periods_immutable
  BEFORE UPDATE OR DELETE ON payroll_periods
  FOR EACH ROW EXECUTE FUNCTION zeitvault_period_immutable();

-- F-03-AK: "Nach Freeze sind Zeiteintraege des Zeitraums nicht mehr
-- aenderbar (DB-Ebene, nicht UI-Ebene)." Neue Stempel-Ereignisse in einer
-- eingefrorenen Periode werden abgelehnt - AUSSER sie kommen ueber den
-- Korrekturweg (corrects_event_id/correction_reason), der dokumentiert ist
-- und die Retro-Differenz speist (ADR-0020). UPDATE/DELETE blockiert
-- bereits der Append-only-Trigger (Kern-Invariante 1).
--
-- Grenzhinweis: Der Trigger prueft die UTC-Monatsgrenze als harte
-- DB-Schranke; die fachliche (lokale, einsatzortscharfe) Zuordnung prueft
-- der Service zusaetzlich VOR dem Insert. Fuer Zonen oestlich von UTC ist
-- die DB-Schranke damit konservativ (blockiert im Grenzfenster zu viel,
-- nie zu wenig fuer den eingefrorenen UTC-Monat).
CREATE OR REPLACE FUNCTION zeitvault_block_frozen_period() RETURNS trigger AS $$
BEGIN
  IF NEW.corrects_event_id IS NOT NULL OR NEW.correction_reason IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM payroll_periods p
    WHERE p.tenant_id = NEW.tenant_id
      AND p.status = 'frozen'
      AND p.period = to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM')
  ) THEN
    RAISE EXCEPTION
      'Periode % ist eingefroren (F-03): Stempel nur noch ueber den dokumentierten Korrekturweg (ADR-0020).',
      to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS stamp_events_frozen_period ON stamp_events;
CREATE TRIGGER stamp_events_frozen_period
  BEFORE INSERT ON stamp_events
  FOR EACH ROW EXECUTE FUNCTION zeitvault_block_frozen_period();
