-- ZeitVault (ADR-0022, findings Nr. 15 / B-10-Rest): Deaktivierungen von
-- Regelsaetzen werden DATIERT. Zusammen mit created_at ist der Regelbestand
-- zu jedem Zeitpunkt T rekonstruierbar (Kappungs-Prinzip aus ADR-0020):
-- wirksam ist, was created_at <= T und (deactivated_at IS NULL oder
-- deactivated_at > T) erfuellt. Eingefrorene Perioden loesen Regeln
-- "as of frozen_at" auf; rueckwirkende Regelaenderungen buchen als
-- F-04-Retro-Differenz im Folgemonat.
ALTER TABLE rule_sets ADD COLUMN IF NOT EXISTS deactivated_at timestamptz;
-- Alt-Deaktivierungen: echter Zeitpunkt nicht rekonstruierbar; der
-- Migrationszeitpunkt ist die ehrliche Obergrenze ("spaetestens jetzt").
-- Fuer davor eingefrorene Perioden bleibt der archivierte Exportinhalt
-- (F-05) der verbindliche Byte-Anker.
UPDATE rule_sets SET deactivated_at = now()
  WHERE active = false AND deactivated_at IS NULL;
