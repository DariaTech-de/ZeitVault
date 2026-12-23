-- ZeitVault (I-01, Paragraf 249 HGB): Bewertungsbasis fuer Urlaubs- und
-- Ueberstundenrueckstellungen als eigener, protokollierter Export-Typ.
ALTER TYPE export_kind ADD VALUE IF NOT EXISTS 'accrual_basis';
