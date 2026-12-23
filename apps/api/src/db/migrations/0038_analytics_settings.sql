-- ZeitVault (H-01, Paragraf 87 Abs. 1 Nr. 6 BetrVG): konfigurierbares
-- Auswertungsverbot je Mandant. Ist die individuelle Leistungsauswertung
-- deaktiviert, liefern Auswertungen nur aggregierte/anonymisierte Daten
-- (k-Anonymitaet, k >= 5). Compliance-Pflichtauswertungen (ArbZG-Verstoesse)
-- bleiben unberuehrt (gesetzliche Pflicht, dokumentiert).
CREATE TABLE IF NOT EXISTS analytics_settings (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             varchar(64) NOT NULL UNIQUE,
  individual_evaluation boolean NOT NULL DEFAULT true,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE analytics_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_settings FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS analytics_settings_tenant_isolation ON analytics_settings;
CREATE POLICY analytics_settings_tenant_isolation ON analytics_settings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
