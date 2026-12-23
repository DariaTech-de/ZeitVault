/**
 * Aufbewahrungs- und Lösch-Engine (E3). Realisiert Kern-Invariante 4:
 * aufbewahrungspflichtige Daten werden NICHT hart gelöscht, sondern bei
 * Austritt/Löschanfrage gesperrt/pseudonymisiert und erst nach Fristablauf
 * automatisiert gelöscht. Diese Logik ist rein und damit testbar.
 *
 * Hinweis: Die Fristen fassen die übliche steuerliche/handelsrechtliche
 * Aufbewahrung zusammen und ersetzen keine Rechtsberatung; maßgeblich sind die
 * offiziellen Vorgaben (GoBD/AO/HGB) je Datenart.
 */
export type RetentionClass = 'gobd_10y' | 'payroll_6y' | 'milog_2y' | 'dsgvo_general';

/** Aufbewahrungsdauer in vollen Jahren je Klasse. */
export const RETENTION_YEARS: Record<RetentionClass, number> = {
  gobd_10y: 10,
  payroll_6y: 6,
  // G-03: Paragraf 17 Abs. 1 MiLoG - Arbeitszeitaufzeichnungen mindestens
  // zwei Jahre aufbewahren.
  milog_2y: 2,
  dsgvo_general: 0,
};

/**
 * G-03: Datenarten mit den auf sie ZUTREFFENDEN Aufbewahrungsklassen. Der
 * Loeschjob respektiert stets die LAENGSTE zutreffende Frist: dieselben
 * Arbeitszeitnachweise sind MiLoG-Aufzeichnung (2 Jahre) UND Bestandteil des
 * Lohnkontos (6 Jahre, Paragraf 41 EStG) - geloescht wird erst nach der
 * laengeren Frist.
 */
export type DataCategory =
  | 'working_time_records'
  | 'payroll_records'
  | 'accounting_documents'
  | 'employee_master_data';

export const DATA_CATEGORY_CLASSES: Record<DataCategory, readonly RetentionClass[]> = {
  working_time_records: ['milog_2y', 'payroll_6y'],
  payroll_records: ['payroll_6y'],
  accounting_documents: ['gobd_10y'],
  employee_master_data: ['dsgvo_general'],
};

/** Laengste Klasse einer Menge (nach Aufbewahrungsjahren). */
export function longestRetentionClass(classes: readonly RetentionClass[]): RetentionClass {
  if (classes.length === 0) {
    throw new Error('Keine Aufbewahrungsklasse angegeben.');
  }
  return [...classes].sort((a, b) => RETENTION_YEARS[b] - RETENTION_YEARS[a])[0]!;
}

/**
 * Loest die Aufbewahrung ueber DATENARTEN auf (G-03): die laengste
 * zutreffende Frist aller Klassen der betroffenen Datenarten bestimmt
 * Klasse und Loeschdatum.
 */
export function resolveRetentionForCategories(
  referenceIso: string,
  categories: readonly DataCategory[],
): { retentionClass: RetentionClass; deletionDueDate: string } {
  const classes = categories.flatMap((c) => DATA_CATEGORY_CLASSES[c]);
  const retentionClass = longestRetentionClass(classes);
  return { retentionClass, deletionDueDate: deletionDueDate(referenceIso, retentionClass) };
}

/**
 * Löschdatum = Referenzdatum + Aufbewahrungsjahre. Die Frist beginnt üblicherweise
 * mit Ablauf des Kalenderjahres; das wird hier konservativ auf den Jahresletzten
 * des Referenzjahres + n Jahre abgebildet (31.12. des Zieljahres).
 */
export function deletionDueDate(referenceIso: string, retentionClass: RetentionClass): string {
  const [year] = referenceIso.split('-').map(Number);
  const due = (year ?? 0) + RETENTION_YEARS[retentionClass];
  return `${due}-12-31`;
}

/** Ist die Löschfrist zum Stichtag (inklusive) abgelaufen? */
export function isDeletionDue(nowIso: string, dueIso: string): boolean {
  return nowIso >= dueIso;
}

export interface Pseudonym {
  displayName: string;
  personnelNumber: string;
}

/**
 * Deterministische Pseudonymisierung personenbezogener Stammdaten. Der
 * technische Bezug (employee_id) bleibt erhalten, damit revisionssichere
 * Zeit-/Audit-Daten weiterhin konsistent referenziert werden, ohne die Person
 * zu identifizieren.
 */
export function pseudonymize(employeeId: string): Pseudonym {
  const token = employeeId.replace(/-/g, '').slice(0, 8).toUpperCase();
  return {
    displayName: `Gesperrt (${token})`,
    personnelNumber: `ANON-${token}`,
  };
}
