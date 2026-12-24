-- D-02 (ADR-0023): Jahresarbeitszeitkonto als eigene Kontoart der
-- bestehenden Konten-Engine (append-only Buchungssaetze, D-04).
ALTER TYPE account_kind ADD VALUE IF NOT EXISTS 'annual_working_time';
