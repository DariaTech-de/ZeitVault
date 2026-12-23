/**
 * Urlaubsanspruchs-Engine (E-01/E-02, BUrlG):
 *
 * Paragraf 3 BUrlG gewaehrt 24 WERKTAGE Mindesturlaub; Werktage sind alle
 * Kalendertage ausser Sonn- und Feiertagen (Mo-Sa, 6-Tage-Basis) - das
 * entspricht 4 Wochen Urlaub. Fuer Beschaeftigte mit weniger Arbeitstagen je
 * Woche wird der Anspruch auf ARBEITSTAGE umgerechnet (gefestigte
 * Rechtsprechung): Anspruch = Basis-Werktage x Arbeitstage_je_Woche / 6.
 * Beispiel: 24 x 5/6 = 20 Arbeitstage bei der 5-Tage-Woche.
 *
 * Wechselt die Wochenverteilung unterjaehrig, wird TAGESGEWICHTET anteilig
 * neu berechnet (E-01-AK): jeder Kalendertag des Jahres traegt den zu seiner
 * Verteilung gehoerenden Anspruchsanteil bei.
 *
 * Rechenweg ohne Float-Drift: Zaehler/Nenner als Ganzzahlen, EINE kaufmaennische
 * Rundung auf Hundertstel-Tage am Ende (vgl. B-12-Invariante fuer Zeitscheiben).
 *
 * Hinweis: Diese Zusammenfassung urlaubsrechtlicher Regeln ersetzt keine
 * Rechtsberatung; massgeblich sind Gesetz und Rechtsprechung.
 */

/** Gueltigkeitsabschnitt einer Wochenverteilung (Kalendertage, inklusiv). */
export interface DistributionPeriod {
  from: string;
  /** Inklusives Ende oder null (bis Jahresende/offen). */
  to: string | null;
  /** Arbeitstage je Woche (1..6). */
  workdaysPerWeek: number;
}

export interface VacationEntitlementInput {
  year: number;
  /** Chronologische, lueckenlose Verteilungs-Abschnitte des Jahres. */
  distributions: DistributionPeriod[];
  /**
   * Jahresurlaub in WERKTAGEN (Mo-Sa-Basis). Gesetzliches Minimum 24
   * (Paragraf 3 BUrlG); vertraglich hoehere Werte zulaessig.
   */
  baseWerktage?: number;
}

export interface VacationEntitlement {
  /** Anspruch in ARBEITSTAGEN der individuellen Verteilung (Hundertstel-genau). */
  days: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dayMs(iso: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`Ungueltiges Datum: '${iso}' (erwartet YYYY-MM-DD).`);
  const [, y, m, d] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d));
}

/** Kalendertage im inklusiven Intervall [from, to]. */
function inclusiveDays(fromIso: string, toIso: string): number {
  return Math.round((dayMs(toIso) - dayMs(fromIso)) / DAY_MS) + 1;
}

/** Schneidet einen Abschnitt auf [windowFrom, windowTo] (inklusiv); null bei leerem Schnitt. */
function clampedDays(
  period: DistributionPeriod,
  windowFrom: string,
  windowTo: string,
): { from: string; to: string; days: number } | null {
  const from = period.from > windowFrom ? period.from : windowFrom;
  const to = period.to === null || period.to > windowTo ? windowTo : period.to;
  if (from > to) return null;
  return { from, to, days: inclusiveDays(from, to) };
}

/**
 * Berechnet den Jahresanspruch in Arbeitstagen der individuellen Verteilung
 * (E-01). Die Verteilungs-Abschnitte muessen das Jahr lueckenlos und
 * ueberlappungsfrei abdecken - Luecken werfen (lautes Scheitern statt
 * stillem Default).
 */
export function computeVacationEntitlement(input: VacationEntitlementInput): VacationEntitlement {
  const base = input.baseWerktage ?? 24;
  if (!Number.isInteger(base) || base < 24) {
    throw new Error(
      `baseWerktage muss eine Ganzzahl >= 24 sein (Paragraf 3 BUrlG, Mindesturlaub): ${base}.`,
    );
  }
  const yearStart = `${input.year}-01-01`;
  const yearEnd = `${input.year}-12-31`;
  const daysInYear = inclusiveDays(yearStart, yearEnd);

  const sorted = [...input.distributions].sort((a, b) => a.from.localeCompare(b.from));
  if (sorted.length === 0) {
    throw new Error('Keine Wochenverteilung angegeben (E-01).');
  }

  // Zaehler in "Basis x Arbeitstage x Kalendertage"; Nenner 6 x Jahrestage.
  let numerator = 0;
  let cursor = yearStart;
  for (const period of sorted) {
    if (!Number.isInteger(period.workdaysPerWeek) || period.workdaysPerWeek < 1 || period.workdaysPerWeek > 6) {
      throw new Error(
        `Arbeitstage je Woche muessen zwischen 1 und 6 liegen: ${period.workdaysPerWeek}.`,
      );
    }
    const clamped = clampedDays(period, yearStart, yearEnd);
    if (!clamped) continue;
    if (clamped.from > cursor) {
      throw new Error(
        `Wochenverteilung hat eine Luecke vor ${clamped.from} (E-01: lueckenlose Abdeckung erforderlich).`,
      );
    }
    if (clamped.from < cursor) {
      throw new Error(`Wochenverteilungen ueberlappen bei ${clamped.from}.`);
    }
    numerator += base * period.workdaysPerWeek * clamped.days;
    cursor = addDays(clamped.to, 1);
  }
  if (cursor <= yearEnd) {
    throw new Error(
      `Wochenverteilung endet vor dem Jahresende (${cursor} unabgedeckt, E-01).`,
    );
  }

  // EINE kaufmaennische Rundung auf Hundertstel-Tage.
  const hundredths = Math.round((numerator * 100) / (6 * daysInYear));
  return { days: hundredths / 100 };
}

function addDays(iso: string, delta: number): string {
  const ms = dayMs(iso) + delta * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}
