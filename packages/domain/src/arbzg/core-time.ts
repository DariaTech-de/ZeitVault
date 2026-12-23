import { intervalMinutes } from './engine';
import type { ArbZgRuleParams, Finding, WorkInterval } from './types';
import { sliceIntervalByLocalDay } from '../localtime/localtime';

/**
 * D-01: Kernzeit des Gleitzeitmodells - das Anwesenheitsfenster (lokale
 * Wanduhr-Minuten), das an ARBEITSTAGEN abzudecken ist. Keine Arbeit am Tag
 * bedeutet keinen Befund (die Kernzeit erzwingt keine Anwesenheit an freien
 * Tagen); teilweise Abdeckung erzeugt eine WARNUNG mit den unabgedeckten
 * Minuten. Die RAHMENZEIT ist ueber das zulaessige Beschaeftigungsfenster
 * (`allowedWork*`, B-07) abgebildet. 0/0 = keine Kernzeit konfiguriert.
 *
 * Hinweis: Die Abdeckung wird ueber die lokalen Tages-Slices gerechnet; an
 * DST-Umstellungstagen ist die Wanduhr-Zuordnung innerhalb eines Slices
 * naeherungsweise (Warn-Charakter des Befunds).
 */
export function evaluateCoreTime(
  intervals: readonly WorkInterval[],
  timeZone: string,
  params: ArbZgRuleParams,
): Finding[] {
  const start = params.coreTimeStartMinute;
  const end = params.coreTimeEndMinute;
  if (end <= start) return []; // 0/0 oder ungueltig: keine Kernzeit
  if (intervals.length === 0) return [];

  // Abgedeckte Wanduhr-Bereiche aus den lokalen Slices der Intervalle.
  const covered: Array<[number, number]> = [];
  for (const interval of intervals) {
    if (intervalMinutes(interval) === 0) continue;
    for (const slice of sliceIntervalByLocalDay(interval, timeZone)) {
      covered.push([slice.startMinute, slice.startMinute + slice.minutes]);
    }
  }
  covered.sort((a, b) => a[0] - b[0]);

  let uncovered = 0;
  let cursor = start;
  for (const [from, to] of covered) {
    if (to <= cursor) continue;
    if (from > cursor) {
      uncovered += Math.min(from, end) - cursor;
    }
    cursor = Math.max(cursor, Math.min(to, end));
    if (cursor >= end) break;
  }
  if (cursor < end) uncovered += end - cursor;

  if (uncovered <= 0) return [];
  return [
    {
      code: 'CORE_TIME_UNCOVERED',
      severity: 'warning',
      message: `Kernzeit nicht vollständig abgedeckt: ${uncovered} min fehlen im Fenster ${fmt(start)}–${fmt(end)}.`,
      details: {
        uncoveredMinutes: uncovered,
        coreTimeStartMinute: start,
        coreTimeEndMinute: end,
      },
    },
  ];
}

function fmt(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}
