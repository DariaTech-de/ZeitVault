-- ZeitVault (F-05, ADR-0020): Der Exportinhalt wird am ExportJob AUFBEWAHRT
-- (Byte-Anker fuer die Reproduzierbarkeit); data_cutoff dokumentiert die
-- created_at-Kappung, mit der ein Export einer eingefrorenen Periode
-- gerechnet wurde. Bestehende Jobs behalten NULL (vor Einfuehrung erzeugt).
ALTER TABLE export_jobs ADD COLUMN IF NOT EXISTS content text;
ALTER TABLE export_jobs ADD COLUMN IF NOT EXISTS data_cutoff timestamptz;
