-- ZeitVault (A-07): Vertrauensarbeitszeit als Arbeitszeitmodell-Kennzeichen.
-- trust_based = true: KEINE Sollzeit-Pruefung (keine Soll-/Abweichungswerte),
-- die ArbZG-Pruefung (B-01..B-06) laeuft unveraendert - keine heimliche
-- Abschaltung des Arbeitsschutzes. Mitarbeitende werden einem Modell
-- zugeordnet (Stammdatum, Aenderung auditiert mit alt->neu-Diff, G-01).
ALTER TABLE work_time_models ADD COLUMN IF NOT EXISTS trust_based boolean NOT NULL DEFAULT false;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS work_time_model_id uuid REFERENCES work_time_models(id);
