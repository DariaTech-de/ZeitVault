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
  /** Chronologische, lueckenlose Verteilungs-Abschnitte des Beschaeftigungszeitraums im Jahr. */
  distributions: DistributionPeriod[];
  /**
   * Jahresurlaub in WERKTAGEN (Mo-Sa-Basis). Gesetzliches Minimum 24
   * (Paragraf 3 BUrlG); vertraglich hoehere Werte zulaessig.
   */
  baseWerktage?: number;
  /** Eintritt (ISO) oder null/weggelassen, wenn vor Jahresbeginn (E-02). */
  hiredAt?: string | null;
  /** Austritt (ISO, letzter Beschaeftigungstag) oder null/weggelassen (E-02). */
  leftAt?: string | null;
  /**
   * E-07: Kuerzung um 1/12 je vollem Kalendermonat einer kuerzenden
   * Abwesenheit (reduces_vacation-Flag; Mechanik wie Paragraf 17 BEEG /
   * Paragraf 4 Abs. 4 PflegeZG). 0..12.
   */
  reductionTwelfths?: number;
}

export interface VacationEntitlement {
  /** Anspruch in ARBEITSTAGEN der individuellen Verteilung (Hundertstel-genau). */
  days: number;
  /** 'full' = voller Jahresanspruch; 'twelfths' = Zwoelftelung (Paragraf 5 BUrlG). */
  method: 'full' | 'twelfths';
  /** Volle Beschaeftigungsmonate im Jahr (nur bei Zwoelftelung belegt). */
  fullMonths?: number;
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

/** Addiert Monate auf ein ISO-Datum; Monatsueberlauf wird auf den Monatsletzten geklemmt. */
function addMonthsClamped(iso: string, months: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`Ungueltiges Datum: '${iso}'.`);
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1 + months;
  const day = Number(match[3]);
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, monthIndex, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** Volle BESCHAEFTIGUNGSmonate ab `anchor` (inklusiv) bis `end` (inklusiv). */
function fullEmploymentMonths(anchor: string, end: string): number {
  let count = 0;
  // Ein voller Monat i ist [anchor+i Monate, anchor+(i+1) Monate - 1 Tag].
  while (addDays(addMonthsClamped(anchor, count + 1), -1) <= end) {
    count += 1;
    if (count > 12) return 12;
  }
  return count;
}

/**
 * Berechnet den Jahresanspruch in Arbeitstagen der individuellen Verteilung.
 *
 * E-01: Basis 24 Werktage (Mo-Sa) x Arbeitstage/6, bei unterjaehrigem
 * Verteilungswechsel tagesgewichtet. E-02 (Paragraf 4/5 BUrlG, Zusammenfassung,
 * ersetzt keine Rechtsberatung):
 * - Zwoelftelung (1/12 je vollem BESCHAEFTIGUNGSmonat) bei (a) Eintritt im
 *   Jahr ohne im Jahr erfuellbare Wartezeit (Eintritt nach dem 01.07.),
 *   (b) Austritt vor erfuellter Wartezeit, (c) Austritt in der ERSTEN
 *   Jahreshaelfte nach erfuellter Wartezeit.
 * - Austritt in der ZWEITEN Jahreshaelfte nach erfuellter Wartezeit: voller
 *   Jahresanspruch (gesetzlicher Urlaub; pro-rata-Klauseln fuer uebergesetzliche
 *   Anteile sind hier nicht modelliert).
 * - Paragraf 5 Abs. 2: Zwoelftel-Bruchteile >= 0,5 Tag werden auf volle Tage
 *   aufgerundet; kleinere Bruchteile bleiben erhalten (kein Abrunden).
 *
 * Die Verteilungs-Abschnitte muessen den Beschaeftigungszeitraum im Jahr
 * lueckenlos und ueberlappungsfrei abdecken - sonst lautes Scheitern.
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
  const hired = input.hiredAt ?? null;
  const left = input.leftAt ?? null;
  if (hired && left && left < hired) {
    throw new Error('Austritt liegt vor dem Eintritt.');
  }
  const windowFrom = hired && hired > yearStart ? hired : yearStart;
  const windowTo = left && left < yearEnd ? left : yearEnd;
  if (windowFrom > windowTo) {
    return { days: 0, method: 'twelfths', fullMonths: 0 };
  }
  const windowDays = inclusiveDays(windowFrom, windowTo);

  const sorted = [...input.distributions].sort((a, b) => a.from.localeCompare(b.from));
  if (sorted.length === 0) {
    throw new Error('Keine Wochenverteilung angegeben (E-01).');
  }

  // Zaehler in "Basis x Arbeitstage x Kalendertage" ueber den
  // Beschaeftigungszeitraum; der Quotient ist der JAHRES-Anspruch unter der
  // in diesem Zeitraum geltenden Verteilungsmischung.
  let numerator = 0;
  let cursor = windowFrom;
  for (const period of sorted) {
    if (!Number.isInteger(period.workdaysPerWeek) || period.workdaysPerWeek < 1 || period.workdaysPerWeek > 6) {
      throw new Error(
        `Arbeitstage je Woche muessen zwischen 1 und 6 liegen: ${period.workdaysPerWeek}.`,
      );
    }
    const clamped = clampedDays(period, windowFrom, windowTo);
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
  if (cursor <= windowTo) {
    throw new Error(
      `Wochenverteilung endet vor dem Beschaeftigungsende (${cursor} unabgedeckt, E-01).`,
    );
  }

  // Wartezeit (Paragraf 4 BUrlG): erfuellt mit Ablauf von 6 Beschaeftigungsmonaten.
  const waitingFulfilledAt = hired ? addMonthsClamped(hired, 6) : null;
  const fulfilledByYearEnd =
    waitingFulfilledAt === null || waitingFulfilledAt <= addDays(yearEnd, 1);
  const fulfilledByExit =
    waitingFulfilledAt === null || (left !== null && waitingFulfilledAt <= addDays(left, 1));

  const leftInYear = left !== null && left >= yearStart && left <= yearEnd;
  const hiredInYear = hired !== null && hired >= yearStart && hired <= yearEnd;
  const firstHalfEnd = `${input.year}-06-30`;

  let twelfths: number | null = null;
  if (leftInYear) {
    if (!fulfilledByExit || windowTo <= firstHalfEnd) {
      twelfths = fullEmploymentMonths(windowFrom, windowTo);
    }
  } else if (hiredInYear && !fulfilledByYearEnd) {
    twelfths = fullEmploymentMonths(windowFrom, windowTo);
  }

  const reduction = input.reductionTwelfths ?? 0;
  if (!Number.isInteger(reduction) || reduction < 0 || reduction > 12) {
    throw new Error(`reductionTwelfths muss eine Ganzzahl 0..12 sein: ${reduction}.`);
  }

  if (twelfths === null) {
    // Voller Anspruch abzueglich E-07-Kuerzung: EINE kaufmaennische Rundung
    // auf Hundertstel-Tage (Zaehler bleibt Ganzzahl).
    const hundredths = Math.max(
      0,
      Math.round((numerator * 100 * (12 - reduction)) / (6 * windowDays * 12)),
    );
    return { days: hundredths / 100, method: 'full' };
  }

  // Zwoelftelung (ggf. zusaetzlich E-07-Kuerzung): eine Rundung auf
  // Hundertstel, dann Paragraf 5 Abs. 2.
  const effectiveTwelfths = Math.max(0, twelfths - reduction);
  let hundredths = Math.round((numerator * 100 * effectiveTwelfths) / (6 * windowDays * 12));
  if (hundredths % 100 >= 50) {
    hundredths = (Math.floor(hundredths / 100) + 1) * 100;
  }
  return { days: hundredths / 100, method: 'twelfths', fullMonths: twelfths };
}

function addDays(iso: string, delta: number): string {
  const ms = dayMs(iso) + delta * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}
