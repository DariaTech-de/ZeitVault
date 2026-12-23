/**
 * G-01: ALT->NEU-Diff fuer Stammdaten-AuditEvents. Nur tatsaechlich
 * geaenderte Felder erscheinen im Diff - der Trail beantwortet "was war
 * vorher?" ohne Rekonstruktion ueber aeltere Events.
 */
export type AuditDiff = Record<string, { old: unknown; new: unknown }>;

export function auditDiff<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
  fields: readonly (keyof T & string)[],
): AuditDiff {
  const changed: AuditDiff = {};
  for (const field of fields) {
    if (!(field in after)) continue;
    const next = after[field];
    if (next === undefined) continue;
    if (before[field] !== next) {
      changed[field] = { old: before[field] ?? null, new: next };
    }
  }
  return changed;
}
