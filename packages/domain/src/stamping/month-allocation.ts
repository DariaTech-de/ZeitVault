import { intervalMinutes, totalMinutes } from '../arbzg/engine';
import type { WorkInterval } from '../arbzg/types';
import { localDateOf, sliceIntervalByLocalDay } from '../localtime/localtime';

/**
 * K-02 (ADR-0018/ADR-0020): Zuordnung der Stunden einer Schicht ueber die
 * Monatsgrenze. Die Regel ist je Mandant/Tarifvertrag KONFIGURIERBAR
 * (Regelparameter `monthBoundaryAllocation`), dokumentiert und ohne stillen
 * Default:
 * - 'shift_start': die GANZE Schicht gehoert zum Monat des lokalen
 *   Schichtbeginns (der mit ADR-0018 explizit beschlossene Standard).
 * - 'minute_split': minutengenaue Splittung an der lokalen Monatsgrenze
 *   (DST-korrekt; Minuten aus kumulierten Grenzen, Summeninvariante B-12).
 */
export type MonthBoundaryAllocation = 'shift_start' | 'minute_split';

export interface MonthAllocation {
  /** Abrechnungsmonat (YYYY-MM). */
  month: string;
  minutes: number;
}

/** Verteilt die Arbeitsminuten einer Schicht auf Abrechnungsmonate (K-02). */
export function allocateWorkMinutesByMonth(
  workIntervals: readonly WorkInterval[],
  shiftStartAt: Date,
  timeZone: string,
  rule: MonthBoundaryAllocation,
): MonthAllocation[] {
  if (rule === 'shift_start') {
    const minutes = totalMinutes(workIntervals);
    return minutes > 0 ? [{ month: localDateOf(shiftStartAt, timeZone).slice(0, 7), minutes }] : [];
  }
  const byMonth = new Map<string, number>();
  for (const interval of workIntervals) {
    if (intervalMinutes(interval) === 0) continue;
    for (const slice of sliceIntervalByLocalDay(interval, timeZone)) {
      const month = slice.date.slice(0, 7);
      byMonth.set(month, (byMonth.get(month) ?? 0) + slice.minutes);
    }
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, minutes]) => ({ month, minutes }));
}
