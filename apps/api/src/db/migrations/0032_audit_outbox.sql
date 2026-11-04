-- ZeitVault (ADR-0021, Kern-Invariante 2): Durable Audit-Outbox. append()
-- persistiert jedes AuditEvent ZUERST hier (gleiche DB wie die
-- Geschaeftsdaten); das Relay versendet in seq-Reihenfolge an den
-- getrennten Ledger-Service und markiert den Versand. Ein persistiertes
-- Ereignis geht bei Ledger-Stoerung nicht mehr verloren.
CREATE TABLE IF NOT EXISTS audit_outbox (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     varchar(64) NOT NULL,
  -- Strikte Versandreihenfolge (mandantenuebergreifend monoton).
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  event         jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text
);
CREATE INDEX IF NOT EXISTS audit_outbox_pending_idx
  ON audit_outbox (seq) WHERE dispatched_at IS NULL;
CREATE INDEX IF NOT EXISTS audit_outbox_tenant_idx ON audit_outbox (tenant_id);
ALTER TABLE audit_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_outbox FORCE  ROW LEVEL SECURITY;
-- RLS (Kern-Invariante 3) mit EXPLIZITEM Relay-Gate (ADR-0021): Das Relay
-- liest und markiert mandantenuebergreifend ueber app.audit_relay = 'on'
-- (transaktions-lokal); EINFUEGEN bleibt strikt mandantengebunden.
-- (tenant_id selbst wird nie geaendert; das Relay setzt nur Versandfelder.)
DROP POLICY IF EXISTS audit_outbox_tenant_isolation ON audit_outbox;
DROP POLICY IF EXISTS audit_outbox_select ON audit_outbox;
DROP POLICY IF EXISTS audit_outbox_insert ON audit_outbox;
DROP POLICY IF EXISTS audit_outbox_update ON audit_outbox;
CREATE POLICY audit_outbox_select ON audit_outbox FOR SELECT
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.audit_relay', true) = 'on'
  );
CREATE POLICY audit_outbox_insert ON audit_outbox FOR INSERT
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY audit_outbox_update ON audit_outbox FOR UPDATE
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.audit_relay', true) = 'on'
  )
  WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.audit_relay', true) = 'on'
  );
