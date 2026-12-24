import type { MonthBoundaryAllocation } from '../stamping/month-allocation';
import type { StampRoundingMode } from '../stamping/rounding';

/** Ein gearbeitetes Zeitintervall (Arbeitszeit, ohne Pausen). */
export interface WorkInterval {
  start: Date;
  end: Date;
}

/** Eine Pause. */
export interface BreakInterval {
  start: Date;
  end: Date;
}

/**
 * Parameter eines ArbZG-Regelpakets. Alle Schwellen in Minuten, damit die
 * Bewertung rein numerisch und zeitzonenunabhaengig bleibt.
 */
export interface ArbZgRuleParams {
  /** Regulaere taegliche Hoechstarbeitszeit (Standard 8 h = 480 min). */
  maxDailyMinutesStandard: number;
  /** Ausgedehnte taegliche Hoechstarbeitszeit mit Ausgleich (10 h = 600 min). */
  maxDailyMinutesExtended: number;
  /** Mindestruhezeit zwischen zwei Arbeitseinsaetzen (11 h = 660 min). */
  minRestMinutes: number;
  /**
   * Schwelle Stufe 1 (6 h = 360 min). § 4 Satz 1 ArbZG: Pause erst bei MEHR
   * ALS dieser Arbeitszeit erforderlich (strikt groesser, B-02).
   */
  breakThreshold1Minutes: number;
  /** Pflichtpause Stufe 1 (30 min). */
  breakMinutesTier1: number;
  /**
   * Schwelle Stufe 2 (9 h = 540 min). § 4 Satz 1: 45 min erst bei MEHR ALS
   * neun Stunden; genau 9:00 h gehoert noch zu "bis zu neun Stunden" (30 min).
   */
  breakThreshold2Minutes: number;
  /** Pflichtpause Stufe 2 (45 min). */
  breakMinutesTier2: number;
  /**
   * § 4 Satz 2 ArbZG: Ruhepausen koennen in Abschnitte von JEWEILS mindestens
   * dieser Laenge aufgeteilt werden (15 min); kuerzere Abschnitte zaehlen nicht.
   */
  breakMinSegmentMinutes: number;
  /**
   * § 4 Satz 3 ArbZG: laenger als diese Zeit (6 h = 360 min) darf nicht
   * HINTEREINANDER ohne Ruhepause gearbeitet werden.
   */
  maxContinuousWorkMinutes: number;
  /**
   * ArbZG-Nachtzeit § 2 Abs. 3, Beginn (Wanduhr-Minute; 23:00 = 1380).
   * Baeckereien/Konditoreien: 22:00 - Abweichung nur per TV-/BV-Regelsatz.
   * NICHT das EStG-Zuschlagsfenster (B-05, night.ts).
   */
  arbzgNightStartMinute: number;
  /** ArbZG-Nachtzeit, Ende (exklusiv; 06:00 = 360; Baecker 05:00). */
  arbzgNightEndMinute: number;
  /**
   * Woechentliche Hoechstarbeitszeit (B-11; 48 h = 2880 min). Wird immer
   * berechnet; Befunde erzeugt sie nur im Modus 'weekly'.
   */
  maxWeeklyMinutes: number;
  /**
   * Vertraglich vereinbarte Wochenarbeitszeit (C-10): Basis des
   * UEBERSTUNDEN-Zaehlers (Mehrarbeit misst dagegen `maxWeeklyMinutes`).
   * 0 = nicht konfiguriert (kein Ueberstunden-Zaehler); neutraler Parameter,
   * die Definition kommt aus dem Tarifvertrag (Regelschicht, B-08).
   */
  contractualWeeklyMinutes: number;
  /**
   * Massstab der Hoechstarbeitszeit (B-11, Rechtsstand-Abschnitt): 'daily'
   * (heutiges ArbZG) oder 'weekly' (nur tarifgebunden, per gruppen-gescoptem
   * Regelsatz umschaltbar). 'daily_and_weekly' gilt NUR fuer Gesetzespakete
   * mit beiden harten Grenzen (JArbSchG, B-07) und ist nicht konfigurierbar.
   */
  maxWorkingTimeMode: 'daily' | 'weekly' | 'daily_and_weekly';
  /**
   * Ruhezeit-Ausgleich (B-03, § 5 Abs. 2): Verkuerzungen unter diese
   * Baseline (gesetzlich 11 h) muessen binnen Frist durch eine Ruhezeit von
   * mindestens `restCompensationMinutes` (12 h) ausgeglichen werden.
   */
  restCompensationBaselineMinutes: number;
  restCompensationMinutes: number;
  restCompensationPeriodMonths: number;
  restCompensationPeriodWeeks: number;
  /**
   * Ausgleichszeitraum fuer den 8-h-Werktagsdurchschnitt (B-01, § 3 ArbZG):
   * Monate ODER Wochen - genau einer der beiden Werte ist > 0.
   */
  averagingPeriodMonths: number;
  averagingPeriodWeeks: number;
  /** Kuerzere Ausgleichsperiode fuer Nachtarbeitnehmer (B-04, § 6 Abs. 2). */
  nightWorkerAveragingPeriodMonths: number;
  nightWorkerAveragingPeriodWeeks: number;
  /** Sonn-/Feiertagsruhe (B-06, §§ 9-11 ArbZG). */
  minFreeSundaysPerYear: number;
  sundayCompensationDays: number;
  holidayCompensationDays: number;
  /**
   * Zulaessiges Beschaeftigungsfenster (Wanduhr-Minuten, lokal): ausserhalb
   * liegender Arbeitsanteil ist ein Verstoss. Erwachsene: 0/1440 (keine
   * Beschraenkung); JArbSchG § 14 (Nachtruhe): 06:00-20:00 (B-07).
   */
  allowedWorkStartMinute: number;
  allowedWorkEndMinute: number;
  /**
   * Rundung der Stempelzeit je Ereignisart (B-12): setzt am EREIGNIS beim
   * Eintragen an, nie je Intervall/Zeitscheibe. Standard IMMER 'none';
   * jede Abweichung ist mitbestimmungspflichtig (BV-Referenz, § 87 Abs. 1
   * Nr. 2 BetrVG) und durch den Regelsatz dokumentiert/auditiert.
   */
  roundingClockIn: StampRoundingMode;
  roundingBreakStart: StampRoundingMode;
  roundingBreakEnd: StampRoundingMode;
  roundingClockOut: StampRoundingMode;
  /**
   * D-01 Gleitzeit: Kernzeit (lokale Wanduhr-Minuten; 0/0 = keine). Die
   * Rahmenzeit ist das zulaessige Beschaeftigungsfenster (`allowedWork*`).
   */
  coreTimeStartMinute: number;
  coreTimeEndMinute: number;
  /**
   * D-01 Gleitzeit: Kappungsgrenze des Gleitzeitkontos in Minuten
   * (0 = keine Grenze). Die Kappung erzeugt einen protokollierten
   * Buchungssatz; die Verfallsregel ist als Stichtags-Kappung abgebildet.
   */
  flextimeCapMinutes: number;
  /**
   * D-02 (ADR-0023): Jahresarbeitszeitkonto. Standardmaessig deaktiviert;
   * Aktivierung ist TV-/BV-Materie (Layering neutral).
   */
  annualAccountEnabled: boolean;
  /** Startmonat des Ausgleichszeitraums (1-12; 1 = Kalenderjahr). */
  annualBalancingStartMonth: number;
  /**
   * Uebertragsgrenze am Periodenende in Minuten: -1 = unbegrenzter Uebertrag
   * (kein Kappungslauf-Eingriff), 0 = kein Uebertrag, >0 = Grenze. Kappung
   * erzeugt einen protokollierten Buchungssatz (kein stiller Verlust).
   */
  annualCarryoverCapMinutes: number;
  /** Ampelschwelle Gelb (Betrag in Minuten; 0 = aus), nur Self-Service. */
  annualAmberThresholdMinutes: number;
  /** Ampelschwelle Rot (Betrag in Minuten; 0 = aus), nur Self-Service. */
  annualRedThresholdMinutes: number;
  /**
   * K-02 (ADR-0018/ADR-0020): Zuordnung einer Grenzschicht zum
   * Abrechnungsmonat - 'shift_start' (ganze Schicht in den Monat des lokalen
   * Schichtbeginns; explizit beschlossener Standard, ADR-0018) oder
   * 'minute_split' (minutengenaue Splittung an der lokalen Monatsgrenze).
   * Neutraler Parameter (Zuordnungs-, keine Schutzfrage), je TV/BV
   * konfigurierbar.
   */
  monthBoundaryAllocation: MonthBoundaryAllocation;
  /**
   * Kulanzfrist (ADR-0019): Solange das letzte Ereignis einer nicht beendeten
   * Schicht juenger ist, gilt sie als 'open'; danach als 'unresolved'.
   * Regelschicht-Parameter (B-08): Abweichungen sind mitbestimmungspflichtig
   * (Paragraf 87 Abs. 1 Nr. 2 BetrVG) und erfordern eine TV-/BV-Referenz.
   */
  openShiftGraceMinutes: number;
}

/**
 * Versioniertes Regelpaket mit Gueltigkeitszeitraum. Gesetzesaenderungen werden
 * als neues, datiertes Paket eingepflegt (ADR-0009, ARCHITEKTUR.md Paragraf 10).
 */
export interface RulePackage {
  id: string;
  version: string;
  /** Gueltig ab (ISO-Datum YYYY-MM-DD, inklusiv). */
  validFrom: string;
  /** Gueltig bis (ISO-Datum, inklusiv) oder null fuer offen. */
  validTo: string | null;
  params: ArbZgRuleParams;
}

export type FindingSeverity = 'warning' | 'violation';

export type FindingCode =
  | 'MAX_DAILY_WORKTIME_EXCEEDED'
  | 'MAX_DAILY_WORKTIME_EXTENDED_EXCEEDED'
  | 'REST_PERIOD_TOO_SHORT'
  | 'REST_PERIOD_UNVERIFIABLE'
  | 'BREAK_MISSING'
  | 'BREAK_TOO_SHORT'
  | 'CONTINUOUS_WORK_EXCEEDED'
  | 'MAX_WEEKLY_WORKTIME_EXCEEDED'
  | 'AVERAGING_LIMIT_EXCEEDED'
  | 'REST_COMPENSATION_MISSING'
  | 'REST_COMPENSATION_PENDING'
  | 'SUNDAY_COMPENSATION_MISSING'
  | 'SUNDAY_COMPENSATION_PENDING'
  | 'HOLIDAY_COMPENSATION_MISSING'
  | 'HOLIDAY_COMPENSATION_PENDING'
  | 'MIN_FREE_SUNDAYS_UNREACHABLE'
  | 'WORK_OUTSIDE_ALLOWED_WINDOW'
  | 'CORE_TIME_UNCOVERED'
  | 'SHIFT_UNRESOLVED';

/** Ein Bewertungsbefund (Warnung oder Verstoss). */
export interface Finding {
  code: FindingCode;
  severity: FindingSeverity;
  message: string;
  /** Numerische Kontextwerte fuer Reporting/Verstossprotokoll. */
  details: Record<string, number>;
}

/** Eingabe fuer die Bewertung eines Arbeitstags. */
export interface WorkDayInput {
  /** Kalendertag (ISO YYYY-MM-DD). */
  date: string;
  intervals: WorkInterval[];
  breaks: BreakInterval[];
  /** Ende des letzten Arbeitseinsatzes am Vortag (fuer Ruhezeit) oder null. */
  previousShiftEnd: Date | null;
  /**
   * previousShiftEnd ist nur eine UNTERGRENZE (Vorschicht unaufgeloest,
   * ADR-0019): Die Ruhezeit ist dann hoechstens die gemessene - ein Verstoss
   * bleibt sicher, Einhaltung ist nicht pruefbar.
   */
  previousShiftEndIsLowerBound?: boolean;
  /**
   * Beginn der ersten Schicht des Tages: Anker der Ruhezeitpruefung auch
   * dann, wenn (noch) keine Intervalle materialisiert sind - z. B. bei einer
   * unaufgeloesten Folgeschicht (ADR-0019): ihr BEGINN ist bekannt, der
   * Ruhezeitverstoss davor damit sicher pruefbar.
   */
  firstShiftStart?: Date | null;
}
