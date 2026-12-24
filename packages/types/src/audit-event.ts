import { z } from 'zod';

/**
 * Lohn-/sicherheitsrelevante Aktionen, die ein unveraenderliches AuditEvent
 * erzeugen (Kern-Invariante 2; ARCHITEKTUR.md Paragraf 9, ADR-0006).
 */
export const auditActionSchema = z.enum([
  // Historisch (A-01/ADR-0017): der direkte time_entries-Schreibpfad ist
  // entfernt; die Actions bleiben fuer Altbestands-Events im Ledger gueltig.
  'time_entry.create',
  'time_entry.correct',
  'time.clock_in',
  'time.break_start',
  'time.break_end',
  'time.clock_out',
  'time.correct',
  'time.correction_request',
  'time.correction_reject',
  'absence.request',
  'absence.approve',
  'absence.reject',
  'absence.cancel',
  'account.post',
  'project_time.book',
  'eau.request',
  'export.run',
  'payroll_mapping.set',
  'payroll_mapping.delete',
  'period.approve_employee',
  'period.approve_manager',
  'period.freeze',
  'absence_type.configure',
  'vacation.profile_set',
  'vacation.settings_set',
  'vacation.notice_sent',
  'absence.sick_recredit',
  'analytics.configure',
  'gdpr.export',
  'org_unit.create',
  'employee.org_unit_assign',
  'absence.delegation_set',
  'absence.delegation_revoked',
  'escalation.run',
  // J-03: SCIM-Zugaenge sind Rechteaenderungen (Kern-Invariante 2).
  'scim.token_create',
  'scim.token_revoke',
  'employee.update',
  'retention.block',
  'retention.anonymize',
  'retention.purge',
  'permission.change',
  'employee.create',
  'employee.photo.set',
  'employee.photo.delete',
  'license.activate',
  'geofence.configure',
  'stamp.flag',
  'terminal.register',
  'nfc.map',
  'work_location.create',
  'work_location.deactivate',
  'employee.work_location.assign',
  'work_time_model.create',
  'collective_agreement.create',
  'collective_agreement.deactivate',
  'rule_set.create',
  'rule_set.deactivate',
  'rules.reprocessing_run',
  'employee_group.create',
  'employee_group.assign',
]);
export type AuditAction = z.infer<typeof auditActionSchema>;

/** Eingabe zum Anhaengen eines Audit-Ereignisses (append-only). */
export const appendAuditEventSchema = z.object({
  tenantId: z.string().min(1),
  action: auditActionSchema,
  actorId: z.string().min(1),
  subjectType: z.string().min(1),
  subjectId: z.string().min(1),
  payload: z.record(z.unknown()).default({}),
});
export type AppendAuditEvent = z.infer<typeof appendAuditEventSchema>;

/**
 * Persistiertes Audit-Ereignis in der hash-verketteten Kette. `hash` deckt den
 * Inhalt inklusive `prevHash` ab; `sequence` ist je Mandant fortlaufend.
 */
export interface AuditEvent extends AppendAuditEvent {
  id: string;
  sequence: number;
  prevHash: string | null;
  hash: string;
  recordedAt: string;
}
