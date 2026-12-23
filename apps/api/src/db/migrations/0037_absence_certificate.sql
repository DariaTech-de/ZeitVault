-- ZeitVault (E-05, Paragraf 9 BUrlG): AU-Nachweis am Krankheits-Antrag.
-- Nur MIT Nachweis werden Urlaubstage im Krankheitszeitraum nachgewaehrt.
ALTER TABLE absence_requests ADD COLUMN IF NOT EXISTS certificate boolean NOT NULL DEFAULT false;
