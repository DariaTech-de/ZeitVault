# ADR-0023: Jahresarbeitszeitkonto als Fortschreibung gegen das Arbeitszeitmodell
**Status:** Akzeptiert – 2026-12-24

## Kontext
D-02 fordert ein Jahresarbeitszeitkonto (Prio S, ohne Akzeptanzkriterium in
der Anforderungsliste). Im Bestand existieren: die Konten-Engine mit
append-only Buchungssätzen und Rückverfolgbarkeit bis zum Ursprungseintrag
(D-04), das Gleitzeitkonto mit Regelparameter-Kappung als protokolliertem
Buchungssatz (D-01), versionierte Regelparameter je TV/BV mit
Stichtagsauflösung (G-06, ADR-0022) und die Soll-Ermittlung je
Mitarbeitendem über das Arbeitszeitmodell (A-07, genutzt im Kug-Nachweis
E-08). Die Parametrierung wurde als Produktentscheidung vorgelegt und am
2026-12-24 entschieden.

## Entscheidung
1. **Kontoart:** Neue Kontoart `annual_working_time` (Minuten) in der
   bestehenden Konten-Engine; Kontoauszug und Einzelbuchungs-Nachweis kommen
   aus D-04 ohne Zusatzaufwand.
2. **Soll-Quelle:** Das Jahres- bzw. Monats-Soll wird kalendergenau aus dem
   zugeordneten Arbeitszeitmodell abgeleitet (Summe der Wochentags-Sollwerte
   über den Zeitraum, begrenzt auf `valid_from`/`valid_to`). Kein eigener
   expliziter Jahreswert. Vertrauensarbeitszeit (`trust_based`) führt kein
   Jahreskonto.
3. **Fortschreibung:** Ein idempotenter Monatslauf bucht je Mitarbeitendem
   `Ist − Soll` (Ist = bewertete Arbeitszeit der Lohn-Aggregation, Kategorie
   `work_time`, ohne Retro-Differenzen); Herkunft `annual_accrual`/Periode.
4. **Periodenende:** Plus-Salden über der Übertragsgrenze werden am Ende des
   Ausgleichszeitraums per protokolliertem Buchungssatz gekappt (Herkunft
   `annual_cap`/Periode, Grund im Buchungssatz) – kein stiller Verlust.
   Minus-Salden werden übertragen (kein automatischer Eingriff zulasten der
   Beschäftigten).
5. **Parameter** auf Regelpaket-Ebene (TV/BV, versioniert, Stichtag):
   `annualAccountEnabled` (Standard: aus), `annualBalancingStartMonth`
   (1–12, Standard 1 = Kalenderjahr), `annualCarryoverCapMinutes`
   (−1 = unbegrenzter Übertrag [Standard], 0 = kein Übertrag, >0 = Grenze),
   `annualAmberThresholdMinutes`/`annualRedThresholdMinutes` (0 = aus).
   Alle im Layering `neutral` (Konto-/BV-Materie, keine Schutzrichtung).
6. **Ampel:** Der Ampelstatus (grün/gelb/rot nach Betrags-Schwellen) ist nur
   im Self-Service der betroffenen Person sichtbar. KEINE Benachrichtigung
   an Führungskräfte in diesem Ausbau (mitbestimmungsnah, BetrVG § 87 –
   wie Geofencing nur per Betriebsvereinbarung/Opt-in, Kern-Invariante 5).

## Begründung
Die Ableitung aus dem Arbeitszeitmodell vermeidet Doppelpflege und behandelt
Teilzeit sowie unterjährige Modellwechsel automatisch korrekt. Monatliche
Fortschreibung passt zur Abrechnungsperioden-Mechanik (ADR-0020) und hält
jede Kontobewegung als nachvollziehbaren Buchungssatz fest (GoBD,
Kern-Invariante 1/2 sinngemäß für Konten: append-only, auditiert).
Kappung mit Protokoll übernimmt das bewährte D-01-Muster. Hinweis: Die
konkrete Ausgestaltung von Übertrag und Verfall ist TV-/BV-abhängig; diese
Zusammenfassung ersetzt keine Rechtsberatung.

## Konsequenzen
- Positiv: Self-Service-Auszug, Rückverfolgbarkeit, Audit und RLS kommen aus
  der bestehenden Konten-Engine; Parametrierung je TV/BV mit Historie.
- Positiv: Kein stiller Verlust – jede Kappung ist ein begründeter
  Buchungssatz.
- Negativ: Die Soll-Logik existiert zweimal (E-08 `targetFor`, D-02
  `sumTargetMinutes`); Konsolidierung als Nebenbefund dokumentiert.
- Negativ: Gesetzliche Feiertage mindern das Soll noch nicht (keine
  Feiertagsquelle am Arbeitszeitmodell, wie Finding 40 beim Kug-Nachweis);
  bis dahin weisen Jahreskonten in Feiertagsmonaten ein zu hohes Soll aus.
- Neutral: Minus-Salden laufen unbegrenzt weiter; eine TV-abhängige
  Verfallsregel zugunsten der Beschäftigten kann als weiterer Parameter
  ergänzt werden.

## Betrachtete Alternativen
- **Expliziter Jahreswert am Arbeitszeitmodell** (z. B. 1 720 h/Jahr):
  entspricht mancher TV-Formulierung, erfordert aber Doppelpflege und eigene
  Zwölftelung bei Ein-/Austritt und Teilzeitwechsel – abgelehnt.
- **Voller Übertrag ohne Kappung:** Konto wächst unbegrenzt und nähert sich
  einem Wertguthaben (§ 7b SGB IV, D-03) ohne dessen Sicherungspflichten –
  abgelehnt.
- **Ampel mit Führungskräfte-Benachrichtigung:** mitbestimmungspflichtige
  Auswertungsnähe; erst als Opt-in per Betriebsvereinbarung sinnvoll –
  zurückgestellt.

## Verweise
- ../ARCHITEKTUR.md Paragraf 8 (Zeitkonten), Paragraf 10 (Regel-Engine),
  Paragraf 12 (Datenschutz/Mitbestimmung)
- [ADR-0009](0009-compliance-regel-engine.md), [ADR-0018](0018-abrechnungstag-vs-zeitscheiben.md),
  [ADR-0020](0020-abrechnungsperiode-freeze-retro.md), [ADR-0022](0022-regelstand-kappung.md)
- Anforderung D-02 in `../requirements/payroll-compliance.md`; Nebenbefunde
  in `../findings.md`
