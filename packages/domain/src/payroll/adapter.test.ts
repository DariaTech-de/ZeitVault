import { describe, expect, it } from 'vitest';
import {
  GENERIC_CSV_ADAPTER,
  listPayrollAdapters,
  payrollAdapter,
  registerPayrollAdapter,
} from './adapter';
import { toPayrollCsv } from './mapping';
import type { PayrollLineItem } from './types';

// F-02: Adapter-Pattern fuer Lohnexport-Ziele. Ein Adapter konsumiert die
// FERTIGEN Lohnzeilen (PayrollLineItem) - ein neues Ziel erfordert keine
// Aenderung an Bewertung oder Mapping (AK).
const items: PayrollLineItem[] = [
  {
    personnelNumber: '1001',
    category: 'worked',
    lohnart: '1000',
    kostenstelle: null,
    kostentraeger: null,
    ausfallschluessel: null,
    value: 480,
    unit: 'minutes',
    factorPercent: null,
    retroPeriod: null,
  },
];

describe('F-02: Payroll-Adapter-Registry', () => {
  it('generic_csv ist registriert und identisch zum neutralen CSV', () => {
    const adapter = payrollAdapter('generic_csv');
    expect(adapter).toBe(GENERIC_CSV_ADAPTER);
    expect(adapter.fileExtension).toBe('csv');
    expect(adapter.serialize(items, { from: '2026-11-01', to: '2026-11-30' })).toBe(
      toPayrollCsv(items),
    );
  });

  it('ein neuer Adapter arbeitet auf denselben Lohnzeilen - ohne Bewertungsaenderung', () => {
    registerPayrollAdapter({
      id: 'test_fixed',
      label: 'Testziel Festbreite',
      fileExtension: 'txt',
      serialize: (rows, meta) =>
        [`# ${meta.from}..${meta.to}`, ...rows.map((r) => `${r.personnelNumber}|${r.lohnart}|${r.value}`)].join(
          '\n',
        ),
    });
    const out = payrollAdapter('test_fixed').serialize(items, { from: '2026-11-01', to: '2026-11-30' });
    expect(out).toBe('# 2026-11-01..2026-11-30\n1001|1000|480');
    expect(listPayrollAdapters().map((a) => a.id)).toContain('test_fixed');
  });

  it('doppelte Registrierung und unbekannte Ziele werfen', () => {
    expect(() =>
      registerPayrollAdapter({
        id: 'generic_csv',
        label: 'Duplikat',
        fileExtension: 'csv',
        serialize: () => '',
      }),
    ).toThrow(/bereits registriert/);
    expect(() => payrollAdapter('datev')).toThrow(/Unbekanntes Exportziel/);
  });
});
