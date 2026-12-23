-- A-01 (ADR-0017): stamp_events ist die EINZIGE Ereignisquelle; der
-- direkte API-Schreibpfad auf time_entries (POST /time-entries,
-- /corrections) ist entfernt. Die Tabelle bleibt fuer den Altbestand
-- erhalten (GoBD: keine Hartloeschung; append-only-Trigger bleibt aktiv)
-- und steht einer kuenftigen materialisierten Projektion offen. Der
-- Stundenzettel ist die deterministische Projektion aus stamp_events.
COMMENT ON TABLE time_entries IS
  'Altbestand/Projektionsziel (ADR-0017): kein API-Schreibpfad; einzige Ereignisquelle ist stamp_events.';
