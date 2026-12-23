import { describe, expect, it } from 'vitest';
import { evaluateCoreTime } from './core-time';
import { ARBZG_2026_V1 } from './rule-packages';

// D-01: Kernzeit (Gleitzeitmodell) - Anwesenheitsfenster, das an Arbeitstagen
// abzudecken ist. Die RAHMENZEIT ist bereits ueber das zulaessige
// Beschaeftigungsfenster (allowedWork*, B-07) abgebildet.
const d = (iso: string): Date => new Date(iso);
const tz = 'Europe/Berlin';

function params(core: { start: number; end: number }) {
  return {
    ...ARBZG_2026_V1.params,
    coreTimeStartMinute: core.start,
    coreTimeEndMinute: core.end,
  };
}

describe('D-01: Kernzeit-Abdeckung', () => {
  const core = { start: 9 * 60, end: 15 * 60 }; // 09:00-15:00

  it('Arbeit 08:00-16:00 lokal deckt die Kernzeit: kein Befund', () => {
    const findings = evaluateCoreTime(
      [{ start: d('2026-07-06T06:00:00Z'), end: d('2026-07-06T14:00:00Z') }],
      tz,
      params(core),
    );
    expect(findings).toHaveLength(0);
  });

  it('Arbeit 10:00-14:00 laesst 2 h Kernzeit unabgedeckt: Warnung mit Minuten', () => {
    const findings = evaluateCoreTime(
      [{ start: d('2026-07-06T08:00:00Z'), end: d('2026-07-06T12:00:00Z') }],
      tz,
      params(core),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      code: 'CORE_TIME_UNCOVERED',
      severity: 'warning',
      details: { uncoveredMinutes: 120 },
    });
  });

  it('ohne Arbeit am Tag kein Befund (Kernzeit erzwingt keine Anwesenheit an freien Tagen)', () => {
    expect(evaluateCoreTime([], tz, params(core))).toHaveLength(0);
  });

  it('ohne konfigurierte Kernzeit (0/0) kein Befund', () => {
    const findings = evaluateCoreTime(
      [{ start: d('2026-07-06T08:00:00Z'), end: d('2026-07-06T09:00:00Z') }],
      tz,
      params({ start: 0, end: 0 }),
    );
    expect(findings).toHaveLength(0);
  });
});
