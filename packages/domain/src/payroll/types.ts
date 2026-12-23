/**
 * Lohn-Mapping-Gerüst (D3). ZeitVault aggregiert interne Kategorien (Arbeitszeit,
 * Abwesenheiten) und bildet sie über eine KONFIGURIERBARE Mapping-Tabelle auf
 * lohnabrechnungsrelevante Schlüssel ab (Lohnart, Kostenstelle, Ausfallschlüssel).
 *
 * WICHTIG: Die konkreten DATEV-Feldlayouts/Datensatzformate werden hier bewusst
 * NICHT erfunden (CLAUDE.md §9). Maßgeblich ist ausschließlich die offizielle
 * DATEV-Schnittstellenbeschreibung; bis diese vorliegt, erzeugt ZeitVault nur
 * einen GENERISCHEN, neutralen CSV-Export. Die Schlüssel (lohnart usw.) sind
 * mandantenseitig gepflegte Codes, keine von ZeitVault vorgegebenen Layouts.
 */
/**
 * Interne Abrechnungskategorien. C-09: Jede Bewertungsart hat ihre EIGENE
 * Kategorie und damit ihre eigene Lohnart (und optional einen eigenen
 * Verguetungsfaktor) im Mapping: 'work_time' = Vollarbeit, 'on_call_duty' =
 * Bereitschaftsdienst, 'standby' = Rufbereitschaft, 'travel' = Reisezeit.
 */
export type PayrollCategory =
  | 'work_time'
  | 'on_call_duty'
  | 'standby'
  | 'travel'
  | 'vacation'
  | 'sick'
  | 'special';

export const PAYROLL_CATEGORIES: readonly PayrollCategory[] = [
  'work_time',
  'on_call_duty',
  'standby',
  'travel',
  'vacation',
  'sick',
  'special',
];

/** Mandantenseitig konfigurierte Zuordnung einer internen Kategorie. */
export interface DatevMappingEntry {
  lohnart: string;
  kostenstelle?: string;
  ausfallschluessel?: string;
  /**
   * Verguetungsfaktor in Prozent (C-09, z. B. Bereitschaftsdienst 60);
   * weggelassen = 100. Wird als eigene Spalte mitgefuehrt - die Minuten
   * bleiben die ECHTEN Minuten (keine stille Skalierung der Zeitdaten).
   */
  factorPercent?: number;
  /**
   * Differenz-Lohnart fuer Retro-Zeilen (F-04, ADR-0020): Korrekturen nach
   * dem Freeze erscheinen im Folgemonat unter DIESER Lohnart. Ohne Pflege
   * werden Retro-Zeilen als offen gemeldet, nie still vermischt.
   */
  retroLohnart?: string;
}

/** Mapping-Tabelle: interne Kategorie -> Abrechnungsschlüssel. */
export type DatevMapping = Partial<Record<PayrollCategory, DatevMappingEntry>>;

/** Aggregierter Wert je Mitarbeitenden und Kategorie für einen Zeitraum. */
export interface PayrollAggregate {
  personnelNumber: string;
  category: PayrollCategory;
  value: number;
  unit: 'minutes' | 'days';
  /**
   * F-04: Ursprungsperiode (YYYY-MM) einer Retro-Differenz; gesetzt nur bei
   * Differenzwerten aus einem bereits eingefrorenen Monat.
   */
  retroPeriod?: string;
  /**
   * I-03: Kostenstelle/Kostentraeger aus der ZUORDNUNG DER ARBEITSZEIT
   * (Projektbuchung bzw. Default des Mitarbeitenden). Gesetzt am Aggregat
   * uebersteuert es die mandantenweite Kostenstelle des Lohnarten-Mappings.
   */
  costCenter?: string | null;
  costObject?: string | null;
}

/** Generische, abrechnungsfertige Zeile (neutral, NICHT DATEV-Datensatzformat). */
export interface PayrollLineItem {
  personnelNumber: string;
  category: PayrollCategory;
  lohnart: string;
  kostenstelle: string | null;
  /** I-03: Kostentraeger der Arbeitszeit-Zuordnung; null = keiner. */
  kostentraeger: string | null;
  ausfallschluessel: string | null;
  value: number;
  unit: 'minutes' | 'days';
  /** Verguetungsfaktor in Prozent (C-09); null = 100. */
  factorPercent: number | null;
  /** F-04: Ursprungsperiode einer Retro-Differenzzeile; null = laufender Monat. */
  retroPeriod: string | null;
}
