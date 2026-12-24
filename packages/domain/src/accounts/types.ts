/**
 * Arbeitszeitkonten (C2). Buchungen sind vorzeichenbehaftet: positive Betraege
 * sind Gutschriften (z. B. Jahresurlaubsanspruch, geleistete Mehrarbeit), negative
 * sind Belastungen (z. B. genommener Urlaub, ausgezahlte Ueberstunden). Der
 * Saldo ergibt sich als Summe der Buchungen.
 *
 * Einheit je Kontoart: `overtime`/`flextime`/`annual_working_time` in
 * MINUTEN, `vacation` in TAGEN. `annual_working_time` ist das
 * Jahresarbeitszeitkonto (D-02, ADR-0023).
 */
export type AccountKind = 'overtime' | 'flextime' | 'vacation' | 'annual_working_time';

export const ACCOUNT_KINDS: readonly AccountKind[] = [
  'overtime',
  'flextime',
  'vacation',
  'annual_working_time',
];

export interface AccountTransaction {
  account: AccountKind;
  /** Vorzeichenbehafteter Betrag (Minuten bzw. Tage je nach Kontoart). */
  amount: number;
  effectiveDate: string;
  reason?: string;
  /** D-04: Herkunft der Bewegung (z. B. 'stamp_event', 'flextime_cap'). */
  sourceType?: string;
  sourceId?: string;
}

export interface AccountBalance {
  account: AccountKind;
  balance: number;
}

/** Eine Buchung des Kontoauszugs mit laufendem Saldo. */
export interface StatementLine extends AccountTransaction {
  runningBalance: number;
}
