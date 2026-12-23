import type { DatevMapping, PayrollAggregate, PayrollCategory, PayrollLineItem } from './types';

export interface MappingResult {
  items: PayrollLineItem[];
  /**
   * Nicht exportierte Werte: Kategorien ohne Mapping-Eintrag sowie
   * Retro-Differenzen ohne gepflegte Differenz-Lohnart (F-04) - fehlende
   * Zuordnungen bleiben sichtbar, nichts wird still vermischt.
   */
  unmapped: Array<{ category: PayrollCategory; value: number; retroPeriod?: string }>;
}

/**
 * Wendet die Mapping-Tabelle auf die Aggregate an. Kategorien ohne Eintrag werden
 * NICHT stillschweigend exportiert, sondern als `unmapped` zurückgegeben, damit
 * fehlende Zuordnungen sichtbar bleiben (keine stillen Lücken in der Abrechnung).
 */
export function mapToLineItems(
  aggregates: readonly PayrollAggregate[],
  mapping: DatevMapping,
): MappingResult {
  const items: PayrollLineItem[] = [];
  const unmapped: MappingResult['unmapped'] = [];

  for (const aggregate of aggregates) {
    const entry = mapping[aggregate.category];
    // F-04: Retro-Zeilen brauchen die EIGENE Differenz-Lohnart; ohne sie
    // wird die Differenz gemeldet statt still unter der normalen Lohnart
    // des laufenden Monats vermischt.
    const lohnart = aggregate.retroPeriod ? entry?.retroLohnart : entry?.lohnart;
    if (!entry || !lohnart) {
      if (aggregate.value !== 0) {
        unmapped.push({
          category: aggregate.category,
          value: aggregate.value,
          ...(aggregate.retroPeriod ? { retroPeriod: aggregate.retroPeriod } : {}),
        });
      }
      continue;
    }
    items.push({
      personnelNumber: aggregate.personnelNumber,
      category: aggregate.category,
      lohnart,
      kostenstelle: aggregate.costCenter ?? entry.kostenstelle ?? null,
      kostentraeger: aggregate.costObject ?? null,
      ausfallschluessel: entry.ausfallschluessel ?? null,
      value: aggregate.value,
      unit: aggregate.unit,
      factorPercent: entry.factorPercent ?? null,
      retroPeriod: aggregate.retroPeriod ?? null,
    });
  }

  return { items, unmapped };
}

const COLUMNS = [
  'personnel_number',
  'category',
  'lohnart',
  'kostenstelle',
  'kostentraeger',
  'ausfallschluessel',
  'value',
  'unit',
  'factor_percent',
  'retro_period',
] as const;

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Generischer, neutraler CSV-Export der Lohnzeilen (feste Spalten, LF, UTF-8).
 * Dies ist KEIN DATEV-Datensatzformat, sondern ein neutrales Interchange-CSV
 * (siehe types.ts / CLAUDE.md §9).
 */
export function toPayrollCsv(items: readonly PayrollLineItem[]): string {
  const header = COLUMNS.join(',');
  const lines = items.map((i) =>
    [
      csvCell(i.personnelNumber),
      csvCell(i.category),
      csvCell(i.lohnart),
      csvCell(i.kostenstelle),
      csvCell(i.kostentraeger),
      csvCell(i.ausfallschluessel),
      csvCell(i.value),
      csvCell(i.unit),
      csvCell(i.factorPercent),
      csvCell(i.retroPeriod),
    ].join(','),
  );
  return [header, ...lines].join('\n') + '\n';
}
