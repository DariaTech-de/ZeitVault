import { describe, expect, it } from 'vitest';
import { computeVacationEntitlement } from './entitlement';

// E-01: BUrlG Paragraf 3 - 24 WERKTAGE Mindesturlaub (Werktage = Mo-Sa,
// also 4 Wochen). Umrechnung auf die individuelle Verteilung der
// Wochenarbeitstage: Anspruch in ARBEITSTAGEN = Basis x Arbeitstage/6.
// Hinweis: Zusammenfassung urlaubsrechtlicher Regeln, ersetzt keine
// Rechtsberatung.

describe('E-01: 24 Werktage Basis, Umrechnung auf die Wochenverteilung', () => {
  it('AK: 5-Tage-Woche -> 20 Arbeitstage', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      distributions: [{ from: '2026-01-01', to: null, workdaysPerWeek: 5 }],
    });
    expect(r.days).toBe(20);
  });

  it('AK: 3-Tage-Woche -> 12 Arbeitstage', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      distributions: [{ from: '2026-01-01', to: null, workdaysPerWeek: 3 }],
    });
    expect(r.days).toBe(12);
  });

  it('6-Tage-Woche -> volle 24 Werktage; vertraglich 30 Werktage -> 25 bei 5-Tage-Woche', () => {
    expect(
      computeVacationEntitlement({
        year: 2026,
        distributions: [{ from: '2026-01-01', to: null, workdaysPerWeek: 6 }],
      }).days,
    ).toBe(24);
    expect(
      computeVacationEntitlement({
        year: 2026,
        baseWerktage: 30,
        distributions: [{ from: '2026-01-01', to: null, workdaysPerWeek: 5 }],
      }).days,
    ).toBe(25);
  });

  it('AK: Wechsel der Verteilung zur Jahresmitte -> anteilige Neuberechnung (tagesgewichtet)', () => {
    // 01.01.-30.06. (181 Tage) 5-Tage-Woche, ab 01.07. (184 Tage) 3-Tage-Woche:
    // 20 x 181/365 + 12 x 184/365 = 9,92 + 6,05 = 15,97 -> 15,97 Tage.
    const r = computeVacationEntitlement({
      year: 2026,
      distributions: [
        { from: '2026-01-01', to: '2026-06-30', workdaysPerWeek: 5 },
        { from: '2026-07-01', to: null, workdaysPerWeek: 3 },
      ],
    });
    expect(r.days).toBeCloseTo(15.97, 2);
    expect(r.days).toBe(Math.round(r.days * 100) / 100); // hundertstel-genau, kein Float-Drift
  });

  it('ungueltige Verteilung (0 oder > 6 Arbeitstage) wird abgewiesen', () => {
    expect(() =>
      computeVacationEntitlement({
        year: 2026,
        distributions: [{ from: '2026-01-01', to: null, workdaysPerWeek: 0 }],
      }),
    ).toThrow();
    expect(() =>
      computeVacationEntitlement({
        year: 2026,
        distributions: [{ from: '2026-01-01', to: null, workdaysPerWeek: 7 }],
      }),
    ).toThrow();
  });
});
