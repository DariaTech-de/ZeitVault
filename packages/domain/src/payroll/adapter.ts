import { toPayrollCsv } from './mapping';
import type { PayrollLineItem } from './types';

/**
 * F-02: Adapter-Pattern fuer Lohnexport-Ziele (SAP, Personio, Sage, Lexware,
 * DATEV, ...). Ein Adapter SERIALISIERT ausschliesslich die fertigen
 * Lohnzeilen (PayrollLineItem) - Bewertung (Zeit -> Minuten/Tage) und
 * Mapping (Kategorie -> Lohnart) bleiben davon unberuehrt; ein neues Ziel
 * erfordert dort keine Aenderung.
 *
 * WICHTIG (CLAUDE.md Abschnitt 9): konkrete Feldlayouts fremder Systeme
 * (insb. DATEV) werden NIEMALS erfunden oder geraten - ein solcher Adapter
 * entsteht erst, wenn die offizielle Schnittstellenbeschreibung in
 * docs/compliance/ hinterlegt ist.
 */
export interface PayrollExportMeta {
  from: string;
  to: string;
}

export interface PayrollTargetAdapter {
  /** Stabiler Bezeichner des Ziels (z. B. 'generic_csv'). */
  readonly id: string;
  readonly label: string;
  readonly fileExtension: string;
  serialize(items: readonly PayrollLineItem[], meta: PayrollExportMeta): string;
}

/** Neutrales Interchange-CSV - das bisherige (und Default-)Exportziel. */
export const GENERIC_CSV_ADAPTER: PayrollTargetAdapter = {
  id: 'generic_csv',
  label: 'Neutrales CSV (Interchange)',
  fileExtension: 'csv',
  serialize: (items) => toPayrollCsv(items),
};

const registry = new Map<string, PayrollTargetAdapter>([[GENERIC_CSV_ADAPTER.id, GENERIC_CSV_ADAPTER]]);

export function registerPayrollAdapter(adapter: PayrollTargetAdapter): void {
  if (registry.has(adapter.id)) {
    throw new Error(`Exportziel '${adapter.id}' ist bereits registriert.`);
  }
  registry.set(adapter.id, adapter);
}

export function payrollAdapter(id: string): PayrollTargetAdapter {
  const adapter = registry.get(id);
  if (!adapter) {
    const known = [...registry.keys()].sort().join(', ');
    throw new Error(`Unbekanntes Exportziel '${id}'. Registriert: ${known}.`);
  }
  return adapter;
}

export function listPayrollAdapters(): PayrollTargetAdapter[] {
  return [...registry.values()];
}
