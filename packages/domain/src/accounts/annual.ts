/**
 * D-02 (ADR-0023): Jahresarbeitszeitkonto - pure Rechenbausteine.
 * Soll kalendergenau aus dem Arbeitszeitmodell (A-07), Ausgleichszeitraum
 * mit konfigurierbarem Startmonat, Ampelstatus nach Betrags-Schwellen.
 */

export interface WorkTimeModelLike {
  /** Sollminuten je ISO-Wochentag, Index 0 = Montag. */
  targetMinutes: readonly number[];
  validFrom: string;
  validTo: string | null;
  /** A-07: Vertrauensarbeitszeit fuehrt kein Soll (und kein Jahreskonto). */
  trustBased: boolean;
}

/** ISO-Wochentag (0 = Montag) eines lokalen Datums YYYY-MM-DD. */
function isoWeekday(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Kalendergenaues Soll eines Zeitraums [from, to] (beide einschliesslich)
 * aus dem Arbeitszeitmodell: Summe der Wochentags-Sollwerte, begrenzt auf
 * die Gueltigkeit des Modells. `null` bei Vertrauensarbeitszeit (kein Soll).
 */
export function sumTargetMinutes(
  model: WorkTimeModelLike,
  from: string,
  to: string,
): number | null {
  if (model.trustBased) return null;
  let sum = 0;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    if (date < model.validFrom) continue;
    if (model.validTo !== null && date > model.validTo) continue;
    sum += model.targetMinutes[isoWeekday(date)] ?? 0;
  }
  return sum;
}

export interface AnnualPeriod {
  /** Schluessel des Ausgleichszeitraums, z. B. '2026' (Beginn-Jahr). */
  key: string;
  /** Erster Tag (einschliesslich), YYYY-MM-DD. */
  start: string;
  /** Letzter Tag (einschliesslich), YYYY-MM-DD. */
  end: string;
}

/**
 * Ausgleichszeitraum, der am `startMonth` (1-12) des angegebenen Jahres
 * beginnt und 12 Monate laeuft. Kalenderjahr: startMonth 1.
 */
export function annualPeriodOf(startYear: number, startMonth: number): AnnualPeriod {
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
    throw new Error(`Ungueltiger Startmonat ${startMonth} (erwartet 1-12).`);
  }
  const start = `${startYear}-${String(startMonth).padStart(2, '0')}-01`;
  const endExclusive = new Date(Date.UTC(startYear, startMonth - 1 + 12, 1));
  const end = new Date(endExclusive.getTime() - 24 * 3600 * 1000).toISOString().slice(0, 10);
  return { key: String(startYear), start, end };
}

export type AnnualTrafficLight = 'green' | 'amber' | 'red';

/**
 * Ampelstatus nach BETRAGS-Schwellen (gilt fuer Plus- wie Minus-Salden).
 * Schwellenwert 0 = Stufe deaktiviert. Nur fuer den Self-Service der
 * betroffenen Person (ADR-0023: keine Benachrichtigung an Fuehrungskraefte).
 */
export function annualTrafficLight(
  balanceMinutes: number,
  amberThresholdMinutes: number,
  redThresholdMinutes: number,
): AnnualTrafficLight {
  const magnitude = Math.abs(balanceMinutes);
  if (redThresholdMinutes > 0 && magnitude >= redThresholdMinutes) return 'red';
  if (amberThresholdMinutes > 0 && magnitude >= amberThresholdMinutes) return 'amber';
  return 'green';
}

/**
 * Kappungsbetrag am Periodenende (ADR-0023): Plus-Saldo ueber der Grenze
 * wird gekappt; Minus-Salden werden uebertragen. `capMinutes` -1 =
 * unbegrenzter Uebertrag (kein Eingriff), 0 = kein Uebertrag.
 */
export function annualCapAmount(balanceMinutes: number, capMinutes: number): number {
  if (capMinutes < 0) return 0;
  if (balanceMinutes <= capMinutes) return 0;
  return -(balanceMinutes - capMinutes);
}
