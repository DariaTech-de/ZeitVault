import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  annualCapAmount,
  annualPeriodOf,
  annualTrafficLight,
  sumTargetMinutes,
} from './annual';

// D-02 (ADR-0023): Soll kalendergenau aus dem Arbeitszeitmodell.
const MODEL = {
  // Mo-Fr 480, Sa/So 0.
  targetMinutes: [480, 480, 480, 480, 480, 0, 0],
  validFrom: '2020-01-01',
  validTo: null,
  trustBased: false,
};

describe('sumTargetMinutes', () => {
  it('Monats-Soll November 2026: 21 Arbeitstage x 480 min', () => {
    expect(sumTargetMinutes(MODEL, '2026-11-01', '2026-11-30')).toBe(21 * 480);
  });

  it('begrenzt auf valid_from/valid_to des Modells', () => {
    const bounded = { ...MODEL, validFrom: '2026-11-16', validTo: '2026-11-20' };
    // Mo 16.11. bis Fr 20.11. = 5 Arbeitstage.
    expect(sumTargetMinutes(bounded, '2026-11-01', '2026-11-30')).toBe(5 * 480);
  });

  it('Vertrauensarbeitszeit hat kein Soll (null)', () => {
    expect(sumTargetMinutes({ ...MODEL, trustBased: true }, '2026-11-01', '2026-11-30')).toBeNull();
  });

  it('Schaltjahr: Februar 2028 enthaelt den 29.02. (Dienstag)', () => {
    // Februar 2028: 29 Tage, 21 Arbeitstage Mo-Fr.
    expect(sumTargetMinutes(MODEL, '2028-02-01', '2028-02-29')).toBe(21 * 480);
  });

  it('Property: Summe der 12 Monats-Solls = Jahres-Soll (Summeninvariante)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2024, max: 2032 }), (year) => {
        let monthly = 0;
        for (let m = 1; m <= 12; m++) {
          const mm = String(m).padStart(2, '0');
          const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
          monthly +=
            sumTargetMinutes(MODEL, `${year}-${mm}-01`, `${year}-${mm}-${String(lastDay).padStart(2, '0')}`) ?? 0;
        }
        const annual = sumTargetMinutes(MODEL, `${year}-01-01`, `${year}-12-31`);
        expect(monthly).toBe(annual);
      }),
    );
  });
});

describe('annualPeriodOf', () => {
  it('Kalenderjahr (Startmonat 1)', () => {
    expect(annualPeriodOf(2026, 1)).toEqual({ key: '2026', start: '2026-01-01', end: '2026-12-31' });
  });

  it('abweichender Startmonat (TV-Jahr ab April) laeuft ueber den Jahreswechsel', () => {
    expect(annualPeriodOf(2026, 4)).toEqual({ key: '2026', start: '2026-04-01', end: '2027-03-31' });
  });

  it('weist ungueltige Startmonate ab', () => {
    expect(() => annualPeriodOf(2026, 0)).toThrow(/Startmonat/);
    expect(() => annualPeriodOf(2026, 13)).toThrow(/Startmonat/);
  });
});

describe('annualTrafficLight', () => {
  it('Betrags-Schwellen gelten fuer Plus- und Minus-Salden', () => {
    expect(annualTrafficLight(0, 3000, 4800)).toBe('green');
    expect(annualTrafficLight(3000, 3000, 4800)).toBe('amber');
    expect(annualTrafficLight(-3000, 3000, 4800)).toBe('amber');
    expect(annualTrafficLight(-4800, 3000, 4800)).toBe('red');
  });

  it('Schwelle 0 deaktiviert die Stufe', () => {
    expect(annualTrafficLight(99999, 0, 0)).toBe('green');
    expect(annualTrafficLight(99999, 0, 4800)).toBe('red');
  });
});

describe('annualCapAmount (ADR-0023)', () => {
  it('kappt nur Plus-Salden ueber der Grenze; Minus wird uebertragen', () => {
    expect(annualCapAmount(6000, 3000)).toBe(-3000);
    expect(annualCapAmount(2000, 3000)).toBe(0);
    expect(annualCapAmount(-2000, 3000)).toBe(0);
    expect(annualCapAmount(-2000, 0)).toBe(0);
  });

  it('Grenze 0 = kein Uebertrag, -1 = unbegrenzt', () => {
    expect(annualCapAmount(1234, 0)).toBe(-1234);
    expect(annualCapAmount(99999, -1)).toBe(0);
  });
});
