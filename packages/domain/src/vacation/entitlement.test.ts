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

// E-02: Anteilige Berechnung bei Ein-/Austritt (Zwoelftelung, Paragraf 5
// BUrlG; Wartezeit 6 Monate, Paragraf 4). Zusammenfassung der gesetzlichen
// Mechanik - ersetzt keine Rechtsberatung.
describe('E-02: Ein-/Austritt (Zwoelftelung, Wartezeit, Aufrundung)', () => {
  const fiveDays = [{ from: '2026-01-01', to: null, workdaysPerWeek: 5 }];

  it('AK: Eintritt 15.07. -> 5 volle Beschaeftigungsmonate -> 5/12 von 20 = 8,33 Tage', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      hiredAt: '2026-07-15',
      distributions: [{ from: '2026-07-15', to: null, workdaysPerWeek: 5 }],
    });
    expect(r.days).toBe(8.33);
  });

  it('AK: Austritt 15.07. nach erfuellter Wartezeit -> VOLLER Jahresanspruch (zweite Jahreshaelfte)', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      hiredAt: '2020-03-01',
      leftAt: '2026-07-15',
      distributions: [{ from: '2026-01-01', to: '2026-07-15', workdaysPerWeek: 5 }],
    });
    expect(r.days).toBe(20);
  });

  it('Austritt 15.06. (erste Jahreshaelfte) -> 5 volle Monate -> 8,33 Tage', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      hiredAt: '2020-03-01',
      leftAt: '2026-06-15',
      distributions: [{ from: '2026-01-01', to: '2026-06-15', workdaysPerWeek: 5 }],
    });
    expect(r.days).toBe(8.33);
  });

  it('Paragraf 5 Abs. 2: Bruchteile >= 0,5 werden auf volle Tage aufgerundet (4/12 von 20 = 6,67 -> 7)', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      hiredAt: '2026-08-15',
      distributions: [{ from: '2026-08-15', to: null, workdaysPerWeek: 5 }],
    });
    expect(r.days).toBe(7);
  });

  it('Eintritt in der ersten Jahreshaelfte mit im Jahr erfuellter Wartezeit -> voller Anspruch', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      hiredAt: '2026-03-01',
      distributions: [{ from: '2026-03-01', to: null, workdaysPerWeek: 5 }],
    });
    expect(r.days).toBe(20);
  });

  it('Austritt vor erfuellter Wartezeit -> Zwoelftelung (Eintritt 01.02., Austritt 20.05. -> 3/12)', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      hiredAt: '2026-02-01',
      leftAt: '2026-05-20',
      distributions: [{ from: '2026-02-01', to: '2026-05-20', workdaysPerWeek: 5 }],
    });
    expect(r.days).toBe(5); // 20 x 3/12 = 5
  });

  it('Verteilung muss nur den Beschaeftigungszeitraum im Jahr abdecken', () => {
    expect(() =>
      computeVacationEntitlement({
        year: 2026,
        hiredAt: '2026-07-15',
        distributions: fiveDays,
      }),
    ).not.toThrow();
  });
});

// E-07: Arten wie Elternzeit/Pflegezeit koennen den Urlaubsanspruch kuerzen
// (reduces_vacation-Flag; Kuerzung 1/12 je vollem Kalendermonat, Mechanik wie
// Paragraf 17 BEEG bzw. Paragraf 4 Abs. 4 PflegeZG - ersetzt keine
// Rechtsberatung).
describe('E-07: Anspruchskuerzung um Zwoelftel je vollem Abwesenheitsmonat', () => {
  it('4 volle Elternzeit-Monate kuerzen 20 Tage um 4/12 -> 13,33', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      distributions: [{ from: '2026-01-01', to: null, workdaysPerWeek: 5 }],
      reductionTwelfths: 4,
    });
    expect(r.days).toBe(13.33);
  });

  it('Kuerzung unter 0 ist unmoeglich; 12/12 -> 0', () => {
    const r = computeVacationEntitlement({
      year: 2026,
      distributions: [{ from: '2026-01-01', to: null, workdaysPerWeek: 5 }],
      reductionTwelfths: 12,
    });
    expect(r.days).toBe(0);
  });
});
