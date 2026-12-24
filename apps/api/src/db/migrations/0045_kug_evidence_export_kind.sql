-- ZeitVault (E-08): Kug-Nachweis (Soll-/Ist-Stunden je Mitarbeitendem und
-- Monat) als eigener, protokollierter Export-Typ. Bewusst OHNE eigene
-- Kug-Berechnung - der Nachweis liefert die Datengrundlage fuer den Antrag.
ALTER TYPE export_kind ADD VALUE IF NOT EXISTS 'kug_evidence';
