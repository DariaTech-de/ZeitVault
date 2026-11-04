# ADR-0022: Regelstand-Kappung je eingefrorener Periode
**Status:** Akzeptiert – 2026-11-04

## Kontext

ADR-0020 fixiert den Datenstand eingefrorener Perioden über die
`created_at`-Kappung der EREIGNISSE (`stamp_events`). Der REGELBESTAND ist
davon nicht erfasst (findings Nr. 15, B-10-Rest): `rule_sets` können
rückwirkend angelegt und deaktiviert werden; `deactivate` kippte bisher nur
ein `active`-Flag, ohne den Zeitpunkt festzuhalten. Folgen:

1. Eine rückwirkende Regelsatz-Anlage nach dem Freeze verändert den
   Re-Run eines eingefrorenen Monats — die Byte-Reproduzierbarkeit (F-05)
   gilt nur „bei unverändertem Regelbestand".
2. Differenzen aus rückwirkenden REGELÄNDERUNGEN erreichen die
   F-04-Retro-Kette nicht: Beide Kappungsstände der Differenzrechnung
   nutzten denselben (aktuellen) Regelbestand.

## Entscheidung

1. **Deaktivierung wird datiert:** `rule_sets.deactivated_at` (Migration
   0033); `deactivateRuleSet` setzt den Zeitpunkt. Zusammen mit dem
   vorhandenen `created_at` ist der Regelbestand zu jedem Zeitpunkt T
   rekonstruierbar: wirksam ist, was `created_at <= T` und
   (`deactivated_at IS NULL` oder `deactivated_at > T`) erfüllt — dieselbe
   Kappungs-Mechanik wie für Ereignisse (ADR-0020), ohne Snapshot-Kopie.
2. **Regelauflösung „as of":** `loadActiveRuleSets(asOf?)` liefert ohne
   Argument den aktuellen Bestand (Live-Pfade unverändert), mit `asOf` den
   historischen Bestand zum Zeitpunkt. Der Lohnexport einer eingefrorenen
   Periode löst Regeln „as of `frozen_at`" auf; die Retro-Differenzrechnung
   (F-04) löst je Kappungsstand auf — Differenzen aus rückwirkenden
   Regeländerungen buchen damit automatisch als Retro-Zeilen im
   Folgemonat (schließt den B-10-Rest für die Lohnseite).
3. **Retro-Vorprüfung erweitert:** Die Prüfung „gab es Änderungen im
   Kappungsfenster?" berücksichtigt neben Ereignissen und Abwesenheiten
   auch Regelsatz-Anlagen/-Deaktivierungen, deren Gültigkeit die Periode
   berührt.
4. **Alt-Deaktivierungen:** Vor der Migration deaktivierte Regelsätze
   erhalten als `deactivated_at` den Migrationszeitpunkt (der echte
   Zeitpunkt ist nicht rekonstruierbar); für davor eingefrorene Perioden
   bleibt der ARCHIVIERTE Exportinhalt (F-05) der verbindliche Byte-Anker.

## Begründung

- Die Kappung nutzt — wie bei den Ereignissen — vorhandene, nicht
  manipulierbare Zeitstempel statt einer Snapshot-Kopie: kein doppelter
  Zustand, keine Drift, dieselbe erklärbare Mechanik („Stand zum
  Zeitpunkt T ist eine Filterfrage").
- Dass Regeländerungs-Differenzen über die bestehende F-04-Formel laufen,
  hält die Retro-Kette einheitlich: EIN Mechanismus für „der Monat war
  abgeschlossen, etwas hat sich rückwirkend geändert" — gleich, ob
  Ereignis oder Regel.

## Konsequenzen

**Positiv:** F-05-Byte-Identität haelt auch bei rueckwirkenden
Regelsatz-Anlagen/-Deaktivierungen; B-10-Differenzen gegenueber dem
eingefrorenen Stand entstehen automatisch als Retro-Buchungen;
`deactivated_at` macht Deaktivierungen nachvollziehbar.

**Negativ:** Nicht erfasst bleiben nachtraegliche Aenderungen an
STAMMDATEN, die in die Bewertung eingehen (Einsatzort-Default/`active`,
`birth_date`, Gruppen-Mitgliedschaften ohne Anlagezeitpunkt) — findings
Nr. 9/15 bleiben dafuer offen; der archivierte Exportinhalt ist weiterhin
der letzte Anker. Mehrmonats-Exportlaeufe mit gemischten Freeze-Staenden
loesen Regeln weiterhin live auf (dokumentiert; der normale Abrechnungslauf
ist der Ein-Monats-Lauf).

**Neutral:** `rule_sets` bleibt eine mutierbare Workflow-Tabelle (kein
Append-only-Trigger); die Kappung braucht nur verlaessliche Zeitstempel.

## Betrachtete Alternativen

- **Regel-Snapshot (jsonb) an der Periode beim Freeze:** verworfen —
  dupliziert den Regelbestand, driftet bei Korrekturen der
  Snapshot-Logik und beantwortet Retro-Differenzen nicht automatisch.
- **Regelsätze unveränderlich machen (append-only):** verworfen —
  Deaktivierung ist ein legitimer Workflow-Schritt; entscheidend ist der
  dokumentierte Zeitpunkt, nicht das Verbot.
- **Freeze blockiert rückwirkende Regelsätze:** verworfen — rückwirkende
  Tarifabschlüsse sind der REALE Hauptfall von B-10; sie müssen abbildbar
  sein und als Differenz nach vorn buchen.

## Verweise

- ../ARCHITEKTUR.md Paragraf 10 (Regel-Engine), Paragraf 8 (GoBD)
- [ADR-0009](0009-compliance-regel-engine.md) (versionierte Regelpakete)
- [ADR-0020](0020-abrechnungsperiode-freeze-retro.md) (Kappungs-Prinzip,
  Retro-Differenzformel)
- [ADR-0021](0021-audit-outbox.md) (Ledger-Vollständigkeit)
