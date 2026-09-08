import { describe, expect, it } from 'vitest';
import { allocateWorkMinutesByMonth } from './month-allocation';

// K-02: Nachtschicht ueber die Monatsgrenze - welchem Abrechnungsmonat
// werden welche Stunden zugeordnet? Die Regel ist KONFIGURIERBAR
// ('shift_start' = ganze Schicht in den Monat des lokalen Schichtbeginns,
// der mit ADR-0018 explizit beschlossene Standard; 'minute_split' =
// minutengenaue Splittung an der lokalen Monatsgrenze) und dokumentiert
// (ADR-0020). Kein impliziter Default.
const d = (iso: string): Date => new Date(iso);
const tz = 'Europe/Berlin';

// AK-Szenario: Schicht 31.01. 22:00 - 01.02. 06:00 lokal (CET) = 21:00Z-05:00Z.
const shiftStart = d('2026-01-31T21:00:00Z');
const work = [{ start: d('2026-01-31T21:00:00Z'), end: d('2026-02-01T05:00:00Z') }];

describe('K-02: konfigurierbare Monats-Zuordnung einer Grenzschicht', () => {
  it("'shift_start': die ganzen 8 h gehoeren zum Januar (Monat des Schichtbeginns)", () => {
    expect(allocateWorkMinutesByMonth(work, shiftStart, tz, 'shift_start')).toEqual([
      { month: '2026-01', minutes: 480 },
    ]);
  });

  it("'minute_split': 2 h Januar (22-24 Uhr), 6 h Februar (0-6 Uhr), minutengenau", () => {
    expect(allocateWorkMinutesByMonth(work, shiftStart, tz, 'minute_split')).toEqual([
      { month: '2026-01', minutes: 120 },
      { month: '2026-02', minutes: 360 },
    ]);
  });

  it('Splittung erhaelt die Summe (auch mit Pausen-Luecken in der Schicht)', () => {
    const withBreak = [
      { start: d('2026-01-31T21:00:00Z'), end: d('2026-01-31T23:30:00Z') },
      { start: d('2026-02-01T00:00:00Z'), end: d('2026-02-01T05:00:00Z') },
    ];
    const split = allocateWorkMinutesByMonth(withBreak, shiftStart, tz, 'minute_split');
    const total = split.reduce((s, a) => s + a.minutes, 0);
    expect(total).toBe(150 + 300);
    expect(allocateWorkMinutesByMonth(withBreak, shiftStart, tz, 'shift_start')).toEqual([
      { month: '2026-01', minutes: 450 },
    ]);
  });
});
