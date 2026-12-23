-- ZeitVault (E-09): Vertretungsregelung fuer Genehmiger - zeitlich begrenzte,
-- widerrufbare Delegation; Entscheidungen der Vertretung werden mit
-- Vertretungsbezug auditiert. Zusaetzlich: notifications.subject_id fuer
-- deduplizierte Eskalations-Benachrichtigungen (ADR-0019).
CREATE TABLE IF NOT EXISTS approver_delegations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   varchar(64) NOT NULL,
  approver_id uuid NOT NULL,
  delegate_id uuid NOT NULL,
  valid_from  date NOT NULL,
  valid_to    date NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approver_delegations_window CHECK (valid_from <= valid_to),
  CONSTRAINT approver_delegations_distinct CHECK (approver_id <> delegate_id)
);
ALTER TABLE approver_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE approver_delegations FORCE  ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approver_delegations_tenant_isolation ON approver_delegations;
CREATE POLICY approver_delegations_tenant_isolation ON approver_delegations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS subject_id varchar(128);
CREATE INDEX IF NOT EXISTS notifications_subject_idx ON notifications (tenant_id, code, subject_id);
