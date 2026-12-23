-- I-03: Kostenstellen-/Kostentraeger-Zuordnung der Arbeitszeit.
-- Projekte tragen Kostenstelle/Kostentraeger; Mitarbeitende eine
-- Default-Kostenstelle fuer nicht projektgebundene Arbeitszeit.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS cost_center varchar(32);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS cost_object varchar(32);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS cost_center varchar(32);
