import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addIsoDays, localDateOf, sliceIntervalByLocalDay } from '../localtime/localtime';
import { dayOfWeek } from '../surcharge/compute';
import { allocateWorkMinutesByMonth } from '../stamping/month-allocation';
import { summarizeWeeks, weekStartOf } from './weekly';
import type { RulePackage } from './types';

/**
 * K-05: Kalender-Kantenfaelle - Schaltjahr, 53. Kalenderwoche und der
 * Jahreswechsel. Wochen werden im System ueber ihren Montag (weekStart)
 * identifiziert, nicht ueber eine Wochen-NUMMER; damit ist die
 * Woche-53-Ambiguitaet (Jahreszugehoerigkeit) konstruktiv ausgeschlossen.
 * 2026 ist ein Jahr mit 53 ISO-Wochen (der 1. Januar 2026 ist ein
 * Donnerstag); seine letzte Kalenderwoche laeuft von Mo 2026-12-28 bis
 * So 2027-01-03 ueber den Jahreswechsel.
 */

const pkg = (maxWeekly: number): RulePackage =>
  ({
    params: {
      maxWeeklyMinutes: maxWeekly,
      maxWorkingTimeMode: 'weekly',
      contractualWeeklyMinutes: 0,
    },
  }) as unknown as RulePackage;

describe('K-05: Kalenderwoche ueber den Jahreswechsel (Woche 53/2026)', () => {
  it('alle Tage von Mo 2026-12-28 bis So 2027-01-03 gehoeren zu EINER Woche', () => {
    for (let i = 0; i < 7; i++) {
      expect(weekStartOf(addIsoDays('2026-12-28', i))).toBe('2026-12-28');
    }
    expect(weekStartOf('2027-01-04')).toBe('2027-01-04'); // naechster Montag
  });

  it('die Wochensumme laeuft ueber die Jahresgrenze in EINEN Topf', () => {
    const days = [
      { date: '2026-12-28', workedMinutes: 480 },
      { date: '2026-12-31', workedMinutes: 480 },
      { date: '2027-01-02', workedMinutes: 480 },
    ];
    const weeks = summarizeWeeks(days, () => pkg(48 * 60));
    expect(weeks).toHaveLength(1);
    expect(weeks[0]).toMatchObject({
      weekStart: '2026-12-28',
      lastDate: '2027-01-02',
      workedMinutes: 1440,
    });
  });

  it('Eigenschaft: weekStartOf liefert immer den Montag derselben Woche', () => {
    fc.assert(
      fc.property(
        // Zeitraum deckt Schaltjahre und mehrere Jahreswechsel ab.
        fc.integer({ min: 0, max: 365 * 6 }),
        (offset) => {
          const date = addIsoDays('2024-01-01', offset);
          const start = weekStartOf(date);
          expect(dayOfWeek(start)).toBe(1); // Montag
          // date liegt in [start, start + 6 Tage]
          expect(start <= date).toBe(true);
          expect(date <= addIsoDays(start, 6)).toBe(true);
          // Idempotenz: der Montag ist sein eigener Wochenbeginn.
          expect(weekStartOf(start)).toBe(start);
        },
      ),
    );
  });
});

describe('K-05: Schaltjahr (29. Februar)', () => {
  it('Datumsarithmetik kennt den 29.02. im Schaltjahr - und nur dort', () => {
    expect(addIsoDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addIsoDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addIsoDays('2027-02-28', 1)).toBe('2027-03-01'); // kein Schaltjahr
    expect(weekStartOf('2028-02-29')).toBe('2028-02-28'); // Dienstag -> Montag
  });

  it('lokale Tagesscheiben am 29.02. (Europe/Berlin, UTC+1 im Winter)', () => {
    // 28.02.2028 23:30 lokal bis 29.02.2028 02:00 lokal.
    const interval = {
      start: new Date('2028-02-28T22:30:00Z'),
      end: new Date('2028-02-29T01:00:00Z'),
    };
    expect(localDateOf(interval.start, 'Europe/Berlin')).toBe('2028-02-28');
    const slices = sliceIntervalByLocalDay(interval, 'Europe/Berlin');
    expect(slices.map(({ date, minutes }) => ({ date, minutes }))).toEqual([
      { date: '2028-02-28', minutes: 30 },
      { date: '2028-02-29', minutes: 120 },
    ]);
    expect(slices[1]!.startMinute).toBe(0); // Mitternacht des 29.02.
  });
});

describe('K-05: Monats-Zuordnung ueber den JAHRESwechsel (K-02-Regeln)', () => {
  // Silvesterschicht Berlin: 31.12.2026 22:00 lokal bis 01.01.2027 06:00 lokal.
  const workIntervals = [
    { start: new Date('2026-12-31T21:00:00Z'), end: new Date('2027-01-01T05:00:00Z') },
  ];
  const startAt = workIntervals[0]!.start;

  it("'shift_start': die ganze Silvesterschicht gehoert zum Dezember", () => {
    expect(allocateWorkMinutesByMonth(workIntervals, startAt, 'Europe/Berlin', 'shift_start')).toEqual([
      { month: '2026-12', minutes: 480 },
    ]);
  });

  it("'minute_split': 120 min Dezember, 360 min Januar - Summeninvariante haelt", () => {
    const parts = allocateWorkMinutesByMonth(workIntervals, startAt, 'Europe/Berlin', 'minute_split');
    expect(parts).toEqual([
      { month: '2026-12', minutes: 120 },
      { month: '2027-01', minutes: 360 },
    ]);
  });

  it('Eigenschaft: minute_split verliert ueber Jahres-/Monatsgrenzen keine Minute', () => {
    fc.assert(
      fc.property(
        // Schichtbeginn in den letzten 72 h des Jahres, Dauer bis 16 h.
        fc.integer({ min: 0, max: 72 * 60 }),
        fc.integer({ min: 1, max: 16 * 60 }),
        (startOffsetMin, durationMin) => {
          const start = new Date(
            new Date('2026-12-29T00:00:00Z').getTime() + startOffsetMin * 60_000,
          );
          const end = new Date(start.getTime() + durationMin * 60_000);
          const parts = allocateWorkMinutesByMonth(
            [{ start, end }],
            start,
            'Europe/Berlin',
            'minute_split',
          );
          const total = parts.reduce((s, p) => s + p.minutes, 0);
          expect(total).toBe(durationMin);
          // Monate sind eindeutig und aufsteigend sortiert.
          const months = parts.map((p) => p.month);
          expect([...new Set(months)]).toEqual(months);
          expect([...months].sort()).toEqual(months);
        },
      ),
    );
  });
});
