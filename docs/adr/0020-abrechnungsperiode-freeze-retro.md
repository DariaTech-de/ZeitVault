# ADR-0020: Abrechnungsperiode, Freeze und Retro-Differenzen
**Status:** Akzeptiert – 2026-09-08

## Kontext

Die Payroll-Compliance-Spezifikation verlangt einen harten Monatsabschluss
(F-03: Freigabekette Mitarbeiter → Führungskraft → HR/Payroll; nach dem Freeze
sind Zeiteinträge des Zeitraums auf DB-Ebene nicht mehr änderbar), Retro-Logik
(F-04: eine Änderung nach abgeschlossenem Monat erzeugt eine Differenzbuchung
im Folgemonat, der Ursprungsmonat bleibt unangetastet und reproduzierbar) und
reproduzierbare Exporte (F-05: gleicher Zeitraum + gleicher Datenstand →
byte-identisches Ergebnis). Dazu kommen die Kopplung des Genehmigungsworkflows
an den Cut-off (E-09: offene Anträge blockieren den Abschluss oder erzwingen
eine dokumentierte Entscheidung) und die konfigurierbare Zuordnungsregel für
Schichten über die Monatsgrenze (K-02).

Scheinbar widersprechen sich F-03 und F-04: Der Zeitraum soll unveränderbar
sein, UND Korrekturen nach dem Abschluss sollen möglich sein. Der Widerspruch
löst sich über die append-only-Architektur (ADR-0017): "Unveränderbar" heißt,
dass der einmal exportierte STAND des Monats fixiert ist — nicht, dass keine
neuen (dokumentierten) Korrektur-Ereignisse mehr entstehen dürfen.

## Entscheidung

1. **Perioden-Entität `payroll_periods`** je Mandant und Kalendermonat
   (`YYYY-MM`) mit der Freigabekette als Status-Sequenz
   `open → employee_approved → manager_approved → frozen`. Jede Stufe
   protokolliert Akteur und Zeitpunkt und erzeugt ein AuditEvent; Stufen
   können nicht übersprungen werden. Eine eingefrorene Periode wird nie
   wieder geöffnet (kein `unfreeze`).

2. **Freeze-Wirkung auf DB-Ebene:** Ein `BEFORE INSERT`-Trigger auf
   `stamp_events` lehnt neue Ereignisse ab, deren `occurred_at` in einer
   eingefrorenen Periode des Mandanten liegt — AUSSER das Ereignis kommt über
   den Korrekturweg (`corrects_event_id` oder `correction_reason` gesetzt).
   UPDATE/DELETE sind bereits durch den Append-only-Trigger blockiert
   (Kern-Invariante 1). Normales (auch nachträgliches) Stempeln in einen
   eingefrorenen Monat ist damit auf DB-Ebene unmöglich; dokumentierte
   Korrekturen bleiben möglich und speisen die Retro-Logik.

3. **Datenstand-Fixierung über `created_at`-Kappung:** Der Lohnexport einer
   eingefrorenen Periode berücksichtigt ausschließlich Ereignisse mit
   `created_at <= frozen_at`. Der Datenstand des Ursprungsmonats ist damit
   dauerhaft fixiert — spätere Korrektur-Ereignisse (per Definition
   `created_at > frozen_at`) verändern ihn nicht. Zusätzlich wird der
   **Exportinhalt selbst** am `export_job` aufbewahrt (F-05): Das Archiv ist
   der Byte-Anker; der Re-Run gegen die Kappung liefert byte-identische
   Ergebnisse bei gleichem Datenstand.

4. **Retro als zustandslose Differenz zwischen Kappungsständen (F-04):** Der
   Lohnexport eines Monats M enthält für jede zuvor eingefrorene Periode P
   die Differenz
   `Aggregat(P, created_at <= cutoff(M)) − Aggregat(P, created_at <= prevCutoff(P, M))`,
   wobei `cutoff(M)` = `frozen_at` von M (falls M eingefroren, sonst der
   Materialisierungszeitpunkt des Laufs) und `prevCutoff(P, M)` = `frozen_at`
   der JÜNGSTEN eingefrorenen Periode strikt zwischen P und M ist (existiert
   keine, `frozen_at` von P selbst). Eine Differenz erscheint so genau in dem
   ersten nach der Korrektur abgeschlossenen (bzw. laufenden) Monat und wird
   durch dessen Freeze „abgesiegelt" — ohne Settlement-Tabelle und ohne dass
   ein Export Zustand mutieren müsste. Differenzzeilen tragen die
   Ursprungsperiode (`retro_period`) und werden über eine eigene
   Differenz-Lohnart (`retro_lohnart` im Lohnartenmapping) ausgewiesen; ohne
   gepflegte Differenz-Lohnart werden sie NICHT still unter der normalen
   Lohnart vermischt, sondern als offen (`unmapped`) gemeldet.

5. **Freeze-Validierung:** Unaufgelöste Schichten in der Periode blockieren
   den Freeze IMMER (ADR-0019: Lohn zahlt nie auf eine Untergrenze; die
   Auflösung trifft ein Mensch). Offene Anpassungs- und Abwesenheitsanträge,
   die die Periode berühren, blockieren den Freeze ODER erfordern eine
   ausdrückliche, dokumentierte Entscheidung der freigebenden Person
   (E-09); die Entscheidung wird an der Periode und im Audit-Ledger
   festgehalten.

6. **K-02-Zuordnungsregel als Regelschicht-Parameter:**
   `monthBoundaryAllocation` bestimmt, welchem Monat die Stunden einer
   Grenzschicht zugeordnet werden: `'shift_start'` (ganze Schicht in den
   Monat des lokalen Schichtbeginns — der mit ADR-0018 EXPLIZIT beschlossene
   Standard, kein stiller Default) oder `'minute_split'` (minutengenaue
   Splittung an der lokalen Monatsgrenze). Der Parameter ist neutral
   (Zuordnungs-, keine Schutzfrage) und je Tarifvertrag/BV konfigurierbar.

## Begründung

- Die `created_at`-Kappung nutzt die vorhandene append-only-Quelle als
  Zeitmaschine: Jeder frühere Datenstand ist eine reine Filterfrage,
  Duplikation entfällt, und die Reproduzierbarkeit folgt aus der
  Unveränderlichkeit der Quelle statt aus Disziplin.
- Die zustandslose Differenzformel macht Retro-Exporte deterministisch und
  wiederholbar: Ein Re-Run desselben (eingefrorenen) Monats liefert dieselben
  Differenzen, weil beide Kappungspunkte fixiert sind. Doppelbuchungen sind
  ausgeschlossen, sobald der Zwischenmonat eingefroren ist — genau der
  Zeitpunkt, ab dem sein Export verbindlich ist.
- Der Trigger setzt die F-03-Forderung wörtlich um („DB-Ebene, nicht
  UI-Ebene") und lässt den einzigen legitimen Pfad (dokumentierte Korrektur)
  offen, statt ihn in der Anwendung zu simulieren.

## Konsequenzen

**Positiv:** F-03/F-04/F-05 ohne Settlement-Zustand; Ursprungsmonat bleibt
byte-reproduzierbar; Retro-Differenzen sind erklärbar (zwei Kappungsstände);
Freeze-Blockaden machen unaufgelöste Schichten und offene Anträge sichtbar,
statt sie in die Abrechnung zu verschleppen.

**Negativ:** Exporte eines noch NICHT eingefrorenen Monats sind nicht
byte-stabil (Materialisierungszeitpunkt läuft mit) — das ist beabsichtigt,
verbindlich ist erst der Freeze. Stammdaten (z. B. Mandanten-Default des
Einsatzorts) sind von der Kappung nicht erfasst; der vollständige
Bewertungs-Snapshot je Mitarbeitendem bleibt offen (findings Nr. 9), der
archivierte Exportinhalt ist bis dahin der Byte-Anker. Abwesenheiten werden
über `decided_at <= frozen_at` gekappt (Genehmigung nach Freeze zählt in den
Folgemonat), nicht über eine eigene Ereignis-Historie.

**Neutral:** Die Freigabekette ist je Periode einstufig-personenbezogen
(wer hat die Stufe ausgelöst); eine personenscharfe Sammel-Freigabe je
Mitarbeitendem (jeder MA zeichnet seinen Monat) kann später auf derselben
Entität ergänzt werden, ohne das Modell zu ändern.

## Betrachtete Alternativen

- **Settlement-Tabelle (verbuchte Differenzen je Export):** verworfen — der
  Export müsste Zustand mutieren; ein Re-Run wäre nicht mehr idempotent und
  F-05 (Reproduzierbarkeit) würde vom Buchhaltungszustand abhängen.
- **Event-Snapshot-Kopie je Freeze:** verworfen — dupliziert die append-only
  Quelle; die `created_at`-Kappung liefert denselben Stand ohne Kopie.
- **Vollsperre auch für Korrekturen:** verworfen — widerspricht F-04; reale
  Retro-Fälle (verspätete Krankmeldung, Fehlbuchung) müssen abbildbar sein.
- **Unfreeze/Wiedereröffnung:** verworfen — verbindlich exportierte Monate
  dürfen nie still neu bewertet werden; der einzige Weg ist die
  Differenzbuchung nach vorn.

## Verweise

- ../ARCHITEKTUR.md Paragraf 8 (GoBD), Paragraf 9 (Audit-Ledger),
  Paragraf 15 (Exporte)
- [ADR-0016](0016-einsatzort-work-location.md) (Bewertungs-Snapshot, offen)
- [ADR-0017](0017-stamp-events-als-ereignisquelle.md) (append-only Quelle)
- [ADR-0018](0018-abrechnungstag-vs-zeitscheiben.md) (Abrechnungstag,
  K-02-Standard)
- [ADR-0019](0019-unresolved-schichten.md) (Freeze-Blockade unaufgelöster
  Schichten)

> Hinweis: Zusammenfassungen rechtlicher Anforderungen ersetzen keine
> Rechtsberatung; maßgeblich sind die offiziellen Quellen.
