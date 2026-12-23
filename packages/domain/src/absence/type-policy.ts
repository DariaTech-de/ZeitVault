/**
 * Abwesenheitsarten-Policy (E-07): Jede Art traegt konfigurierbare Flags
 * `reducesVacation` (kuerzt den Urlaubsanspruch um 1/12 je vollem
 * Kalendermonat), `paid` (Entgeltfortzahlung) und `svRelevant`
 * (SV-Beitragspflicht des Entgelts). Die Defaults bilden die gesetzliche
 * Grundmechanik ab und sind je Mandant uebersteuerbar
 * (`absence_type_configs`):
 *
 * - Urlaub/Sonderurlaub: bezahlt, SV-pflichtig, keine Kuerzung.
 * - Krankheit: Entgeltfortzahlung (EFZG; das 6-Wochen-Fenster ist hier
 *   VEREINFACHT als Flag je Art abgebildet, nicht je Falldauer).
 * - Mutterschutz/Beschaeftigungsverbot: bezahlt (Mutterschutzlohn/Zuschuss,
 *   Paragrafen 18-20 MuSchG), KEINE Kuerzung (Paragraf 24 MuSchG).
 * - Elternzeit: unbezahlt, nicht SV-relevant; Kuerzung 1/12 je vollem Monat
 *   (Paragraf 17 BEEG - ein ARBEITGEBERRECHT, das eine Erklaerung
 *   voraussetzt; der Default bildet die uebliche Ausuebung ab und ist
 *   abschaltbar).
 * - Pflegezeit: unbezahlt; Kuerzungsrecht analog (Paragraf 4 Abs. 4
 *   PflegeZG), Default wie Elternzeit.
 *
 * Hinweis: Zusammenfassung arbeits-/sozialrechtlicher Regeln, ersetzt keine
 * Rechtsberatung; massgeblich sind die offiziellen Quellen.
 */
export type ExtendedAbsenceType =
  | 'vacation'
  | 'sick'
  | 'special'
  | 'maternity_protection'
  | 'parental_leave'
  | 'care_leave'
  | 'employment_ban';

export const EXTENDED_ABSENCE_TYPES: readonly ExtendedAbsenceType[] = [
  'vacation',
  'sick',
  'special',
  'maternity_protection',
  'parental_leave',
  'care_leave',
  'employment_ban',
];

export interface AbsenceTypePolicy {
  reducesVacation: boolean;
  paid: boolean;
  svRelevant: boolean;
}

export const DEFAULT_ABSENCE_TYPE_POLICIES: Record<ExtendedAbsenceType, AbsenceTypePolicy> = {
  vacation: { reducesVacation: false, paid: true, svRelevant: true },
  sick: { reducesVacation: false, paid: true, svRelevant: true },
  special: { reducesVacation: false, paid: true, svRelevant: true },
  maternity_protection: { reducesVacation: false, paid: true, svRelevant: true },
  employment_ban: { reducesVacation: false, paid: true, svRelevant: true },
  parental_leave: { reducesVacation: true, paid: false, svRelevant: false },
  care_leave: { reducesVacation: true, paid: false, svRelevant: false },
};
