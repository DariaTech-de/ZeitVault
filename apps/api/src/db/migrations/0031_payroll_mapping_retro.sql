-- ZeitVault (F-04, ADR-0020): Differenz-Lohnart je Kategorie. Korrekturen
-- nach dem Freeze erscheinen im Folgemonat unter DIESER Lohnart; ohne
-- Pflege werden Retro-Zeilen als offen gemeldet, nie still vermischt.
ALTER TABLE payroll_mappings ADD COLUMN IF NOT EXISTS retro_lohnart varchar(32);
