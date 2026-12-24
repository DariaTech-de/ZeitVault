# Findings (Nebenbefunde außerhalb des aktuellen Schnitts)

Arbeitsregel: Kein Scope-Creep — was unterwegs auffällt, wird hier notiert und
im passenden Schnitt bearbeitet.

## Aus Schnitt 1 (2026-07-08)

1. **Implicit-Close bei vergessenem Ausstempeln — VERWORFEN (PO-Entscheidung
   2026-07-08).** Die 12-h-Regel definierte reale §-5-/§-4-Verstöße weg
   (16-h-Schicht ohne Pause „endet" nach Faltung am letzten Ereignis) und
   blockierte legitime lange Schichten mit erfasster Pause. Ersatz ist das
   **unresolved-Zustandsmodell** ([ADR-0019](adr/0019-unresolved-schichten.md)):
   `clock_in` ist immer erfolgreich, die nicht beendete Vorschicht wird
   `unresolved` (Ende bleibt unbekannt, `workedAtLeastUntil` ist ausdrücklich
   eine Untergrenze), Auflösung ausschließlich durch Menschen.
2. **`time`-Modul (direkter `time_entries`-Schreibpfad) noch nicht konsolidiert.**
   Gemäß ADR-0017 wird `time_entries` zur deterministischen Projektion; die
   Umsetzung erfolgt mit der Zeitscheiben-Pipeline in Schnitt 4. Bis dahin
   bleibt das Doppelmodell (A-01 „teilweise").
3. **Alte Fold-API (`foldStampDay`/`computeStampStatus`/`evaluateStampDay`)**
   wird in der API nicht mehr genutzt, bleibt aber exportiert (Domain-Tests,
   Abwärtskompatibilität). Aufräumen, wenn Schnitt 4 die letzten Verbraucher
   (Vorschau-Endpunkte) migriert.
4. **Dashboard:** Chart-Achse läuft in der Zeitzone des
   Mandanten-Default-Einsatzortes (der Europe/Berlin-Fallback wurde entfernt,
   der Default ist Pflicht-Stammdatum); `presentNow` ist schichtbasiert
   (offene Schicht zählt unabhängig vom Kalendertag). Mandanten mit
   Einsatzorten in mehreren Zeitzonen sehen die Tageszuordnung je
   Mitarbeiter-Zeitzone, die Achse bleibt die des Default-Einsatzortes.
5. **GoBD-Rohdatenexport (`runGobd`) behält bewusst UTC-Periodengrenzen**
   (Rohdaten, reproduzierbare Prüfsumme; Kommentar im Code). Die fachliche
   Periodensemantik wird mit F-03/F-05 (Schnitt 5) formalisiert — Checksummen
   ändern sich dann kontrolliert.
6. **Reporting-Zeitzonenauflösung** je Mitarbeiter nutzt den Zeitraumbeginn;
   Einsatzort-Wechsel INNERHALB eines Berichtszeitraums werden erst mit der
   Zeitscheiben-Pipeline (Schnitt 4) tag-genau aufgelöst.
7. **Web-UI zeigt `lateEntry` und unaufgelöste Schichten noch nicht an** — die
   API liefert die Felder (DayListing) bereits; UI-Kennzeichnung nachziehen
   (Beschriftung „mindestens bis" für `workedAtLeastUntil`, ADR-0019).
8. **B-03-Live-Ruhezeitprüfung** fiel als Nebeneffekt der gemeinsamen
   Tagessicht an (previousShiftEnd wird beim Stempeln verkettet). Die
   10-h-Ausnahme mit Ausgleich bleibt Schnitt 3.

## Aus dem adversarialen Review zu Schnitt 1 (2026-07-08)

9. **Mandanten-Default und `active` von Einsatzorten haben keine
   Gültigkeitshistorie** (anders als `employee_work_locations`): Ein
   Default-Wechsel oder `deactivate()` ändert rückwirkend die Auflösung —
   und damit Abrechnungstag/Zeitzone — bereits bewerteter, nicht
   eingefrorener Tage. Endgültige Antwort ist der persistierte
   **Bewertungs-Snapshot** (ADR-0016), der mit der Zeitscheiben-Pipeline
   (Schnitt 4) und dem Perioden-Freeze (F-03/F-05, Schnitt 5) kommt; bis
   dahin ist das GoBD-Spannungsfeld hier dokumentiert. Bei Bedarf zusätzlich
   Gültigkeitshistorie für den Default (`valid_from`/`valid_to`) erwägen.
10. **AuditEvents werden nach dem DB-Commit an den Ledger gesendet** (alle
    Schreibpfade, nicht nur Schnitt 1): Ist der Ledger-Dienst nicht
    erreichbar, existiert die Änderung dauerhaft ohne Ledger-Event
    (Kern-Invariante 2 verletzt sich im Fehlerfall leise). Benötigt eine
    Architekturentscheidung (transaktionale Outbox oder Kompensation) —
    spätestens mit dem Perioden-Freeze (Schnitt 5), der auf
    Ledger-Vollständigkeit angewiesen ist.

## Aus Schnitt 4 (2026-07-09)

11. **Spec-AK C-08 nennt Hessen irrig als Land ohne Fronleichnam** („kein
    Fronleichnam in ganz HE"): Fronleichnam ist in Hessen LANDESWEIT
    gesetzlicher Feiertag (Hessisches Feiertagsgesetz). Der Kalender und der
    AK-Test bilden die echte Rechtslage ab (Unterscheidung stattdessen über
    BY vs. SN ohne Gemeinde-Schlüssel demonstriert); Spec-Korrektur
    empfohlen. Hinweis: ersetzt keine Rechtsberatung.
12. **`time_entries`-Konsolidierung und persistierter Bewertungs-Snapshot
    (F-05/ADR-0016) sind bewusst NICHT Teil von Schnitt 4** — die
    Zuschlags-Pipeline bewertet ad hoc gegen den aktuell aufgelösten
    Einsatzort. Der Snapshot (samt Antwort auf Nr. 9) kommt
    schnittplan-konform mit dem Perioden-Freeze in Schnitt 5 (F-03/F-05).
13. **Web-/Mobile-Erfassung bietet die Bewertungsart (C-09) noch nicht zur
    Auswahl an** — API, Offline-Sync und Korrektur-Vererbung tragen
    `workKind` bereits; UI-Auswahl (Kommen als Bereitschaftsdienst/
    Rufbereitschaft/Reisezeit) nachziehen, zusammen mit den offenen
    UI-Kennzeichnungen aus Nr. 7.
14. **Zuschlagsbeträge im Report sind eine Vorschau, kein Zahllauf**: Die
    §-3b-Klassifikation liefert Minuten und (bei gesetztem Grundlohn)
    Cent-Beträge mit den zwei Freistellungs-Anteilen; die Übergabe an die
    Lohnabrechnung läuft weiterhin über den generischen Export (F-01 bleibt
    durch die fehlende DATEV-Schnittstellenbeschreibung blockiert).

## Aus Schnitt 5 (2026-09-08)

15. **Regel- und Stammdatenbestand sind nicht je Periode fixiert**: Die
    `created_at`-Kappung (ADR-0020) friert die EREIGNISSE eines Monats ein,
    nicht die Regelsaetze (`rule_sets` sind rueckwirkend anleg-/deaktivierbar)
    und nicht die Einsatzort-Stammdaten (Nr. 9). Byte-Reproduktion eines
    eingefrorenen Monats gilt daher „bei unveraendertem Regel-/
    Stammdatenbestand"; der archivierte Exportinhalt (F-05) ist der
    verbindliche Byte-Anker. Vollstaendige Loesung: Regelstand-/
    Bewertungs-Snapshot je Periode beim Freeze (schliesst auch den
    B-10-Rest: Differenzen aus rueckwirkenden Regelaenderungen).
16. **Perioden-Freigabekette existiert nur als API** (`/periods`): Web-UI
    fuer MA-/FK-/HR-Freigabe, Freeze mit Entscheidungsdialog (E-09) und
    Perioden-Statusanzeige fehlt - zusammen mit den offenen
    UI-Kennzeichnungen aus Nr. 7/13.
17. **Audit-Outbox-Entscheidung (Nr. 10) ist jetzt faellig**: Der Freeze
    (F-03) und die Retro-Kette (F-04) verlassen sich auf
    Ledger-Vollstaendigkeit; AuditEvents werden weiterhin NACH dem
    DB-Commit gesendet. Die Architekturentscheidung (transaktionale Outbox
    oder Kompensation) liegt beim Product Owner - im Schnitt-5-Status
    ausdruecklich vorgelegt, bewusst nicht eigenmaechtig gebaut.

## Aus dem Nachtrag zu Schnitt 5 (2026-11-04)

18. **Nr. 10/17 entschieden und umgesetzt (ADR-0021):** AuditEvents laufen
    ueber eine durable Outbox in der Anwendungs-DB; ein nicht erreichbarer
    Ledger verliert keine Ereignisse mehr und bricht keine Nutzeraktion
    mehr ab. Offen als geplanter Folgeschritt: die Aufrufstellen
    schrittweise auf die atomare Transaktionskopplung `append(event, tx)`
    migrieren (bis dahin bleibt ein kleines Crash-Fenster zwischen
    Geschaefts-Commit und Outbox-Einfuegen); Monitoring der Outbox-Tiefe
    (attempts/last_error) in die Ops-Dashboards aufnehmen.
19. **Nr. 15 fuer die REGELSCHICHT geschlossen (ADR-0022):**
    `rule_sets.deactivated_at` + Aufloesung "as of frozen_at"; rueckwirkende
    Regelaenderungen buchen als F-04-Retro-Differenz (B-10 damit
    implementiert). WEITER OFFEN aus Nr. 9/15: Stammdaten ohne
    Zeitpunkt-Historie (Einsatzort-Default/active, Geburtsdatum,
    Gruppen-Mitgliedschaften ohne Anlagezeitpunkt) - der archivierte
    Exportinhalt (F-05) bleibt dafuer der Byte-Anker.

## Aus Schnitt 6 (2026-12-23)

20. **Urlaubsabzug zählt tagesmengenbasiert, nicht wochentag-genau**: Der
    Abzug genommener Urlaubstage (`working-days.ts`) zählt Mo–Fr; das
    Anspruchsmodell (E-01) rechnet dagegen mit individuellen Arbeitstagen
    je Woche. Bei Verteilungen ungleich Mo–Fr (z. B. 4-Tage-Woche Di–Fr
    oder Samstagsarbeit) weicht der Abzug vom tatsächlichen Dienstplan ab.
    Sauber wäre ein wochentag-genaues Verteilungsmodell je Profil
    (welche Wochentage sind Arbeitstage). Gleiches gilt für die
    E-05-Nachgewährung, die dieselbe Tagesmenge nutzt.

21. **`paid`-Flag der Abwesenheitsarten vereinfacht das EFZG-Fenster**:
    Krankheit ist pauschal „bezahlt" konfiguriert; die 6-Wochen-Grenze der
    Entgeltfortzahlung (§ 3 EFZG) und der Übergang zum Krankengeld sind
    nicht abgebildet. Für den Lohnexport ist das heute nur eine
    Kategorie-Frage (sick-Spalte), die Fristverfolgung fehlt.

22. **Kürzungs-Defaults Elternzeit/Pflegezeit sind ausgeübtes
    Gestaltungsrecht**: § 17 Abs. 1 BEEG erlaubt die Zwölftel-Kürzung,
    erzwingt sie nicht; Default ist „kürzt" (konfigurierbar je Mandant,
    `absence_type_configs`). Produktentscheidung dokumentieren; ersetzt
    keine Rechtsberatung.

23. **E-05-Attest ist ein Flag, keine eAU-Kopplung**: Die Nachgewährung
    verlangt `certificate=true` am Antrag; eine automatische Übernahme aus
    dem eAU-Abruf (E-06) ist nicht verdrahtet.

24. **I-01-Tagessatz ist eine vereinfachte Bewertung**: Stundensatz x
    vertragliche Wochenminuten / Urlaubs-Arbeitstage. Der
    Referenzzeitraum des § 11 BUrlG (13 Wochen, inkl. Zuschläge/
    variabler Bestandteile) und Rückstellungszinsen/§ 253 HGB sind nicht
    abgebildet - als Bewertungsbasis gekennzeichnet, ersetzt keine
    Steuerberatung.

25. **H-01 unterdrückt Dashboards, nicht alle Reports**: Die
    k-Anonymität greift im Admin-Dashboard; personenscharfe
    COMPLIANCE-Reports (ArbZG-Verstöße, Erfassungslücken) bleiben bewusst
    verfügbar (gesetzliche Pflichtauswertung). Timesheet/Zuschläge sind
    rollenbeschränkt, aber nicht flag-gekoppelt - bei strengen
    Betriebsvereinbarungen nachschärfen.

26. **Orgeinheits-Zuordnung ohne Historie**: `employees.org_unit_id` ist
    eine Stichtagszuordnung; der Verstoßreport filtert nach HEUTIGER
    Einheit, nicht nach der Einheit zum Verstoßzeitpunkt. Teil des
    bekannten Stammdaten-Historie-Themas (Nr. 9/15).

27. **auditor-Rolle existiert, H-03 (Betriebsrats-Sicht) weiter offen**:
    Eine BR-Rolle mit aggregiertem Lesezugriff (k ≥ 5) wäre auf derselben
    Matrix-Grundlage (H-02) klein umsetzbar.

## Aus Schnitt 7 (2026-12-23)

28. **`auditDiff` bisher nur am Employee-Update-Pfad**: Weitere mutierende
    Stammdaten-Pfade (Einsatzort-Deaktivierung, Org-Zuordnung,
    Urlaubsprofil-Upsert, Analytics-Einstellung) auditieren den neuen
    Wert, nicht den Diff. Das Muster (`audit-diff.ts`) ist vorhanden und
    sollte dort nachgezogen werden.

29. **Eskalationslauf ist API-getriggert**: `POST /absences/escalations/run`
    muss von außen angestoßen werden (Cron/BullMQ-Job fehlt im Produkt).
    Für den Betrieb gehört ein wiederkehrender Job in die
    Deployment-Vorlagen (infra), sonst eskaliert nichts automatisch.

30. **Delegations-Identität ist die Auth-User-ID**: `approver_delegations`
    prüft nicht, ob `delegate_id` ein existierender Mitarbeiter/Benutzer
    des Mandanten ist (Genehmiger-Identitäten kommen aus Keycloak, nicht
    aus `employees`). Eine Fremd-ID bewirkt nichts Schädliches (die
    Vertretung greift nur, wenn sich genau diese ID anmeldet), aber eine
    Existenzprüfung gegen das IdM wäre sauberer.

31. **G-02-AK weicht bewusst vom Bestand ab (Meldung, keine stille
    Andersbauung)**: Die AK verlangt Soft-Delete-Spalten `voided_at`/
    `voided_by`/`void_reason` AM Datensatz. Das wäre ein UPDATE des
    Originals und kollidiert mit Kern-Invariante 1 (TimeEntry/StampEvent
    sind append-only, DB-Trigger verhindert UPDATE/DELETE). Umgesetzt ist
    das fachlich äquivalente Storno-Muster: neues Event mit
    `corrects_event_id` + Pflicht-Grund (= void_reason), Original bleibt
    unverändert bestehen, Akteur und Zeitpunkt stehen im AuditEvent
    (= voided_by/voided_at). Falls Auswertungen eine Void-Sicht brauchen,
    wäre sie als VIEW ableitbar (kein Schreibpfad). Bitte AK bestätigen
    oder anpassen.

## Aus Schnitt 8 (2026-12-23)

32. **Unversionierter API-Alias aktiv**: `/api/...` wird übergangsweise
    identisch zu `/api/v1/...` bedient (J-04, Politik in
    `docs/api/VERSIONIERUNG.md`). Vor Einführung von v2 muss der Alias
    abgekündigt und die Nutzung (Logs) geprüft werden.

33. **Arbeitszeitmodell-Zuordnung ohne Historie**: `employees.
    work_time_model_id` ist eine Stichtagszuordnung; ein Modellwechsel
    wirkt rückwirkend auf die Soll-/Abweichungs-Annotation des
    Stundenzettels (die Modell-Gültigkeit `valid_from/to` begrenzt das
    nur grob). Teil des bekannten Stammdaten-Historie-Themas (Nr. 9/15,
    26). Die ArbZG-Bewertung ist davon unberührt.

## Aus Schnitt 9 (2026-12-23)

34. **Kostenstellen-Split gilt nicht für Retro-Differenzzeilen**: Die
    Retro-Deltas (F-04) werden je (Personalnummer, Kategorie, Einheit)
    gebildet; eine Differenz-Minute lässt sich keiner einzelnen
    Projektbuchung mehr zuordnen. Retro-Zeilen laufen daher ohne
    Arbeitszeit-Kostenstelle (nur Mapping-KST). Falls Kostenrechnung je
    Retro-Zeile gebraucht wird: PO-Entscheidung über ein Verfahren
    (z. B. anteilig nach dem Split der Ursprungsperiode).

35. **Projektbuchungen sind Zuordnungs-, keine Bewertungsquelle**: Im
    Lohnexport werden Projektminuten auf das aus `stamp_events` bewertete
    Arbeitszeitvolumen gekappt; Überbuchung (mehr Projektminuten als
    gearbeitete Zeit) wird nicht gemeldet, nur stillschweigend gekappt.
    Ein Prüfbericht „Projektbuchung > Arbeitszeit" wäre ein sinnvoller
    Folgeausbau.

36. **AVV-Anlage 2 (Subunternehmerliste) offen**: Die AVV-Vorlage und die
    TOM-Dokumentation liegen vor; die konkrete Liste der
    Unterauftragnehmer (Hosting, KMS, eAU-Gateway) ist eine
    DariaTech-Produkt-/Einkaufsentscheidung und je Einsatz zu befüllen.

37. **time_entries-Altbestand**: Mit der A-01-Konsolidierung (ADR-0017)
    bleibt die Tabelle `time_entries` als Altbestand erhalten (GoBD,
    append-only). Vor Produktivgängen mit Bestandsdaten ist zu
    entscheiden, ob Altbestände einmalig in `stamp_events` nachmigriert
    werden oder dauerhaft als reines Archiv verbleiben.

## Aus Schnitt 10 (2026-12-23)

38. **Manuelles WCAG-2.1-AA-Audit extern zu beauftragen**: Das
    automatisierte axe-Audit der Mitarbeiter-Oberflächen ist grün
    (Light und Dark, `apps/web/a11y/audit.mjs`), deckt aber nur den
    maschinell prüfbaren Ausschnitt der AA-Kriterien ab. Für eine
    Konformitätsaussage (BFSG-Kontext) sind Screenreader-, Tastatur-
    und Reflow-Prüfungen durch eine Fachstelle nötig; das Audit-Skript
    ist dafür die Vorarbeit. Zudem läuft es bewusst nicht als CI-Gate
    (braucht laufenden Stack); Aufnahme in die CI wäre ein Folgeausbau.

39. **Dashboard-Wochenkennzahl nutzt lokale Browser-Woche**: Die
    K-05-Tests decken die bewertungsrelevante Wochenlogik
    (`weekStartOf`/`summarizeWeeks`) ab. Die reine Anzeige-Kennzahl
    „Woche" im Admin-Dashboard rechnet den Wochenbeginn separat
    (dayOfWeek-Logik im Service). Kein Abrechnungsbezug; eine
    Vereinheitlichung auf `weekStartOf` wäre Kosmetik.

## Aus Schnitt 11 (2026-12-24)

40. **Kug-Nachweis: Soll ohne Feiertagsabzug**: Das Arbeitszeitmodell
    (A-07) kennt nur Wochentags-Sollwerte, keine Feiertage. Der
    E-08-Nachweis weist das Modell-Soll daher auch an gesetzlichen
    Feiertagen aus; die Feiertagsbehandlung (landesabhängig je
    Einsatzort) müsste als Soll-Minderung ergänzt werden, sobald eine
    Feiertagsquelle am Arbeitszeitmodell hängt. Im Nachweis ist das
    transparent (neutrale Datengrundlage, keine Kug-Berechnung);
    für den Antrag korrigiert der Anwender bzw. ein Folgeausbau.

41. **SCIM-`userName` und OIDC-Subject müssen übereinstimmen (IdM-Konfiguration)**:
    `/me` löst den angemeldeten Nutzer über `employees.external_id` auf;
    SCIM (J-03) schreibt dorthin den `userName` des IdM (i. d. R. den UPN).
    Der Keycloak-Verbund (Federation mit Entra ID / AD) muss daher im
    OIDC-Token dasselbe Subject liefern (Subject-Mapping auf den UPN oder
    angepasster `TENANT_CLAIM`-/Claim-Mapper). Das ist eine
    Deployment-Konfiguration, kein Code; vor Produktivgang je Kunde
    verifizieren. Dokumentiert in `docs/api/SCIM.md`.

42. **BEHOBEN (2026-12-24): Tenant-Kontextverlust im OIDC-Modus**: Der
    Verdacht aus dem J-03-Bau wurde bestätigt und behoben.
    `TenantContextService.enterWith` NACH einem `await` im Guard erreicht
    den Route-Handler nicht zuverlässig: AsyncLocalStorage bindet an den
    Async-Frame des Guards, und ob der Store den Router erreicht, hängt
    von der Form der Async-Kette ab (empirisch: `setImmediate`-Continuations
    kommen durch, Timer- und Socket-Continuations wie JWKS-/DB-Abrufe
    nicht — teils abhängig davon, ob ein zweiter Guard in der Kette liegt,
    also potenziell FLAKY). Der produktive OIDC-Zweig des `TenantGuard`
    war damit betroffen; der dev-Modus (synchrones `enterWith`) maskierte
    es in allen Tests. Fix: Guards legen den verifizierten Kontext am
    Request ab (`TENANT_CONTEXT_KEY`), der global registrierte
    `TenantContextInterceptor` (tenant.module, `APP_INTERCEPTOR`) setzt
    ihn SYNCHRON unmittelbar vor jedem Handler; `RolesGuard` liest mit
    Request-Fallback, da Guards vor Interceptors laufen. Der SCIM-Pfad
    (J-03) nutzt denselben Mechanismus. Regressionstest
    `test/oidc-context.itest.ts` stellt den OIDC-Modus mit asynchronem
    Token-Verify end-to-end nach (mit und ohne RolesGuard in der Kette).
    Merksatz für künftigen Code: `enterWith` nie nach einem `await` in
    Guards/Middleware verwenden.
43. **SCIM-Tokens ohne automatisches Ablaufdatum**: Rotation ist
    organisatorisch festzulegen (Empfehlung in `docs/api/SCIM.md`:
    jährlich sowie bei Personalwechsel im IdM-Betrieb). Ein optionales
    `expires_at` wäre ein kleiner Folgeausbau.

44. **Soll-Ermittlung existiert zweimal**: Der Kug-Nachweis (E-08,
    `targetFor` im `ExportService`) und das Jahresarbeitszeitkonto (D-02,
    `sumTargetMinutes` in `packages/domain/src/accounts/annual.ts`) rechnen
    das Arbeitszeitmodell-Soll mit identischer Logik, aber getrenntem Code.
    E-08 sollte auf die Domain-Funktion umgestellt werden (reiner Refactor,
    durch `kug-evidence.itest.ts` abgesichert) — bewusst nicht im
    D-02-Schnitt gemischt.

45. **Jahreskonto-Soll ohne Feiertagsabzug**: Wie beim Kug-Nachweis
    (Finding 40) kennt das Arbeitszeitmodell keine gesetzlichen Feiertage;
    das Monats-Soll des Jahresarbeitszeitkontos ist in Feiertagsmonaten
    entsprechend zu hoch (Konto zu negativ). Sobald eine Feiertagsquelle
    am Arbeitszeitmodell bzw. Einsatzort hängt, in `sumTargetMinutes`
    einspeisen und per Reprocessing-Korrekturbuchung nachziehen; bis dahin
    im Self-Service transparent (siehe ADR-0023, Konsequenzen).
