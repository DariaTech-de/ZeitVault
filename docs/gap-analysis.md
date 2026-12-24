# Gap-Analyse: Payroll-Compliance (gegen docs/requirements/payroll-compliance.md)

Stand: 2026-07-08. Methodik: Domain-Modelle und Bewertungslogik zuerst gelesen
(`packages/domain`), dann API-Services, Schema/Migrationen und Testabdeckung
(`apps/api/test/*.itest.ts`, `packages/domain/**/*.test.ts`). Status
„implementiert" nur bei Code-Fundstelle UND Test, der das Akzeptanzkriterium
abdeckt. Zeilennummern beziehen sich auf den Stand von Commit `3f7fbf5`.

Aufwand: S < 1 Tag, M = 1–3 Tage, L > 3 Tage bzw. strukturell.

## Gap-Tabelle

| Req-ID | Status | Fundstelle (Datei:Zeile) | Begründung | Aufwand |
|---|---|---|---|---|
| A-01 | implementiert | `stamp_events` einzige Ereignisquelle (ADR-0017); Stundenzettel = deterministische Projektion; Nachtschichten seit Schnitt 1 (K-02) | Konsolidierung abgeschlossen: der konsumentenlose Parallel-Schreibpfad `POST /time-entries(/corrections)` ist entfernt (Migration 0044, Tabelle bleibt als Altbestand mit aktivem append-only-Trigger); Korrektur/Nacherfassung läuft über den Stamping-Pfad (`corrects_event_id` + Pflicht-Grund). | S |
| A-02 | implementiert | `packages/types/src/stamp.ts:16-23` (location optional); Test: `apps/api/test/geofence.itest.ts:61-74` (Stempel ohne Ort → `not_required`), alle Stempel-Tests laufen ortlos | Ort ist optionales Attribut; Eintrag ohne Ortsangabe ist der Normalfall. | — |
| A-03 | implementiert | Schnitt 1: Pflicht-`reason` + Marker (`stamping.service.ts` stamp(); Spalten `late_entry`/`late_reason`, Migration 0019); Genehmigungs-Workflow setzt die Marker ebenfalls (`correction.service.ts`); Offline-Sync markiert mit systemischer Begründung `offline_sync` (A-06 bleibt möglich). Tests: `apps/api/test/stamping-shifts.itest.ts` | Nacherfassung > 24 h erfordert eine Begründung und wird dauerhaft markiert. | — |
| A-04 | implementiert | Trigger: `apps/api/src/db/migrations/0001_stamping.sql:30-39`; Test: `apps/api/test/append-only.itest.ts:23-36` (UPDATE und DELETE schlagen fehl) | Append-only auf DB-Ebene, testabgedeckt. Strenger als AK: UPDATE ist unabhängig vom Status verboten. | — |
| A-05 | implementiert | Alle Kanäle über `StampingService.stamp` (Terminal delegiert, source 'terminal'); AK-Beweis: identische Zeiten über terminal vs. web → identische Minuten und Befund-Codes im Stundenzettel (`channel-equivalence.itest.ts`) | — | S |
| A-06 | implementiert | Client-Queue (`sync/queue.ts`) + Server-Dedup (`stamp()`-sync, onConflictDoNothing); AK-Beweis Ende-zu-Ende: Reconnect sendet alles erneut plus Neues → accepted 1 / duplicates 2, keine Dubletten (`channel-equivalence.itest.ts`) | — | S |
| A-07 | implementiert | `work_time_models.trust_based` (Migration 0042) + Zuordnung `employees.work_time_model_id` (Änderung über auditierten G-01-Pfad); Stundenzettel annotiert Soll/Abweichung je Tag — bei trust_based bewusst leer (KEINE Sollzeit-Prüfung), ArbZG-Befunde laufen nachweislich unverändert (`trust-based.itest.ts`) | Zuordnung ist Stichtagszuordnung ohne Historie (Finding 33). | S |
| A-08 | implementiert | Flag je Mandant: `apps/api/src/db/schema.ts:137-144` (geofence_settings.enabled); aus → keine Positionsauswertung: `apps/api/src/geofence/geofence.service.ts:138-155`; Test: `apps/api/test/geofence.itest.ts:61-74` | Bei deaktiviertem Flag wird die Position nicht ausgewertet und kein Geodatum persistiert (`location_check='not_required'`, site/distance NULL). | — |
| B-01 | implementiert | Schnitt 3: `arbzg/averaging.ts` (rollierendes Fenster, Monate ODER Wochen konfigurierbar; werktäglicher 8-h-Durchschnitt Mo–Sa); Report `GET /reports/averaging`. Tests: `averaging.test.ts` (AK: 10-h-Tage ohne Ausgleich → Verstoß; mit Ausgleich kein Befund), Service-Level `averaging.itest.ts` | Feiertagsbereinigung des Werktagsbegriffs folgt mit der C-08-Integration (dokumentiert). | — |
| B-02 | implementiert | Schnitt 0 (2026-07-08): strikte Schwellen `packages/domain/src/arbzg/engine.ts` (`requiredBreakMinutes`, „mehr als"), Abschnitte ≥ 15 min (`countableBreakMinutes`), max. 6 h am Stück (`evaluateContinuousWork`); Tests mit Gesetzeswortlaut + AK-Matrix: `engine.test.ts` (6:00→0, 6:01→30, 9:00→30, 9:01→45; 3×10 min zählt nicht; Netto-Bezugsgröße; Satz-3-Fälle) | Bezugsgröße ist die Arbeitszeit (netto) — Intervalle enthalten nur Arbeit, Pausen getrennt. Die Engine VALIDIERT nur (kein Auto-Pausenabzug); der frühere `>=`-Fehler erzeugte falsche Verstoßmeldungen, keine Unterbezahlung. | — |
| B-03 | implementiert | Schichtübergreifende 11-h-Prüfung (Schnitt 1, AK) + Schnitt 3: 10-h-Verkürzung per TV-Regelsatz mit AUSGLEICHSPFLICHT (`arbzg/rest-compensation.ts`: ≥ 12-h-Ruhe binnen Monat/4 Wochen; Warnung vor, Verstoß nach Fristablauf; im Verstoßreport). Tests: `rest-compensation.test.ts` + `rest-compensation.itest.ts` | Ruhezeit-Anker ist der Schichtbeginn — auch vor unaufgelösten Folgeschichten sicher prüfbar (ADR-0019). | — |
| B-04 | implementiert | Schnitt 3: `night_worker`-Stammdatum (Migration 0023, § 2 Abs. 5; Pflege durch HR) + eigene kürzere Ausgleichsperiode (`nightWorkerAveragingPeriod*`, Gesetz 1 Monat). Test deckt die Abweichung zu B-01 ab (`averaging.test.ts`/`averaging.itest.ts`: überzogener Juni kippt nur für Nachtarbeitnehmer). | — |
| B-05 | implementiert | Schnitt 3: `arbzg/night.ts` — ArbZG-Nachtzeit (23–6; Bäcker 22–5 per TV-Regelsatz `arbzgNight*Minute`) getrennt vom festen EStG-Fenster (20–6). AK-Beweis-Test: 20:30 → `taxNightBonus=true`, `arbzgNightWork=false` (`night.test.ts`). | — |
| B-06 | implementiert | Schnitt 3: `arbzg/sunday-rest.ts` (Ersatzruhetag binnen 14 Tagen/8 Wochen mit Fristüberwachung: PENDING-Warnung vor, MISSING-Verstoß nach Fristablauf; 15-freie-Sonntage-Zählung je Jahr) + `GET /reports/sunday-rest?year=`. Tests: `sunday-rest.test.ts` + `sunday-rest.itest.ts`. Feiertage einsatzortscharf (Bundesland). | — |
| B-07 | implementiert | Schnitt 3: `JARBSCHG_2026_V1` (8 h/Tag UND 40 h/Woche, Pausen 30/60 min bei > 4,5/6 h, max. 4,5 h am Stück, 12 h Freizeit, Beschäftigungsfenster 06–20 Uhr) + `selectLawPackage` wählt die Gesetzes-Baseline je Bewertungstag über das optionale Geburtsdatum (Migration 0022, Zweckbindung dokumentiert) — Umschaltung am 18. Geburtstag automatisch. Tests: `minors.test.ts` + Ende-zu-Ende `minors.itest.ts` (Tag vor/am 18. Geburtstag). | — |
| B-08 | implementiert | Schnitt 2: `collective_agreements` + `rule_sets` (Migration 0020, RLS/FORCE); Referenzpflicht doppelt erzwungen (DB-CHECK `rule_sets_agreement_required` + Service-Validierung Existenz/aktiv/Ebene, `rules.service.ts`). Tests: `apps/api/test/rules.itest.ts` (RLS, „ohne Referenz nicht aktivierbar", falsche Ebene, Deaktivierungsschutz) | Abweichender Regelsatz ist ohne existierendes, aktives `collective_agreement`-Objekt nicht aktivierbar; BV kann ermächtigenden TV referenzieren (`based_on_id`). Kulanzfrist (ADR-0019) hängt als `openShiftGraceMinutes` an der Regelschicht. | — |
| B-09 | implementiert | Schnitt 2: `packages/domain/src/arbzg/layering.ts` (Reihenfolge Gesetz→TV→BV→individuell dokumentiert; Schutzrichtung je Parameter; Günstigkeitsprinzip; `RuleConflictError` bei gleicher Ebene/gleichem Parameter/verschiedenen Werten, individueller Verschlechterung und fehlender Referenz). Tests: `layering.test.ts` (9 Fälle) + Anlage-Probeauflösung im Service (409 statt vergifteter Bewertung, `rules.itest.ts`). Alle Bewertungspfade lösen je Abrechnungstag auf; Herkunft je Parameter via `GET /rules/effective`. | Konflikte werfen explizit — keine stille Priorisierung. | — |
| B-10 | implementiert | Schnitt 2: `rule_sets` mit Gueltigkeit je Satz; rueckwirkende Anlage/Deaktivierung triggert Neubewertungs-Lauf mit Protokoll + Audit (`reprocessing.service.ts`). Schnitt 5 + Nachtrag (ADR-0020/0022): Differenzen gegenueber dem eingefrorenen Stand entstehen als F-04-Retro-Buchungen - fuer EREIGNIS-Aenderungen (created_at-Kappung) UND fuer rueckwirkende REGELAENDERUNGEN (`rule_sets.deactivated_at`, Migration 0033; Aufloesung "as of frozen_at", `loadActiveRuleSets(asOf)`). Tests: `reprocessing.itest.ts`, `retro-export.itest.ts`, `rule-freeze.itest.ts` | Stammdaten (Einsatzort-Default, Geburtsdatum, Gruppen-Mitgliedschaften) bleiben ohne Kappung (findings Nr. 9/15-Rest). | — |
| B-11 | implementiert | Schnitt 3: Mitarbeitergruppen (Migration 0021, RLS) + gruppen-gescopte Regelsätze; `maxWorkingTimeMode: daily|weekly` (tarifgebunden), Wochensummen IMMER parallel berechnet (`arbzg/weekly.ts`), Befunde je Modus. Tests: `weekly.test.ts` + `employee-groups.itest.ts` (Gruppe weekly: 55 h → Wochenverstoß, keine Tagesbefunde; außerhalb: Tagesmaßstab). | — |
| B-12 | implementiert | Schnitt 3: Rundungsmodi je Ereignisart als Regelparameter (`rounding*`, Standard immer 'none'; nur per BV-Regelsatz, individuell abgewiesen — mitbestimmungspflichtig); `stamp()`/Offline-Sync wenden den am Stempeltag wirksamen Modus AM EREIGNIS an; Audit-Payload trägt Modus + Roh-Zeitstempel. Summeninvariante als Property-Test (Schnitt-1-Nachtrag). Tests: `rounding-config.itest.ts`. Offen bleibt nur die Betrags-/Lohnartenrundung (Schnitt 4, C-Block). | — |
| B-13 | implementiert | Schnitt 3: Prüfung beim Erfassen ✓ (Findings in Antwort/Heute inkl. Live-Ruhezeit); Verstöße erzeugen sofort eine FK-Inbox-Warnung (`notifications`, Migration 0024, RLS; `GET /notifications` + gelesen-Markierung). Test: `notifications.itest.ts`. | „Planen" existiert nicht — Anbindung folgt mit der Schichtplanung (vermerkt). | — |
| C-01 | implementiert | Schnitt 4: `packages/domain/src/surcharge/estg3b.ts` (Klassifikation je MINUTE an echten Instants, Wanduhr via Einsatzort-Zeitzone) + Pipeline `apps/api/src/reporting/surcharge-report.service.ts` (`GET /reports/surcharges`: echte Stempel → Korrektur-Abschluss → Schichten). Tests: `estg3b.test.ts` (Splittung exakt an 20:00) + `surcharge-report.itest.ts` | Die alte spans-basierte Engine (`compute.ts`) bleibt für konfigurierbare TV-Sätze; gesetzliche §-3b-Fenster/Sätze sind bewusst NICHT konfigurierbar (ADR-0018). | — |
| C-02 | implementiert | Schnitt 4: 40-%-Fenster 0–4 Uhr NUR bei Arbeitsaufnahme vor 0 Uhr (`estg3b.ts`, `shiftStartAt < localDayStart`); night40/night25 partitionieren die Nacht (nie beide). AK-Tests wörtlich: 22–6 → 40 % für 0–4; 01–06 → nur 25 % (`estg3b.test.ts`) | — | — |
| C-03 | implementiert | Schnitt 4: Sonntagsklasse minutengenau am lokalen Datum (`estg3b.ts`); an echte Stempel angebunden (`surcharge-report.itest.ts`) | — | — |
| C-03a | implementiert | Schnitt 4: Fortwirkung 0–4 Uhr des Folgetags als EINE Mechanik mit C-02/C-04a (`carryoverOf`: Tagesklasse des Vortags um 23:59 wirkt bei Aufnahme vor 0 Uhr fort). AK-Tests wörtlich: So 22 – Mo 6 → 50 % bis Mo 04:00; Mo 01–06 → kein Sonntagszuschlag | — | — |
| C-04 | implementiert | Schnitt 4: Feiertag 125 % inkl. 31.12. ab 14:00 (Teiltagsbeginn, Minute 840); Fortwirkung 0–4 wie C-03a. Tests: `estg3b.test.ts` | Welche Tage Feiertage sind, entscheidet der Einsatzort (C-08). | — |
| C-04a | implementiert | Schnitt 4: mit C-02/C-03a als eine Fortwirkungs-Mechanik; AK-Test Feiertag 22:00 – Folgetag 06:00 → 125 % bis 04:00 | — | — |
| C-05 | implementiert | Schnitt 4: 150-%-Klasse für 24.12. ab 14:00, 25./26.12., 01.05. (`estg3b.ts`); Konkurrenz: 25.12. als Feiertag → NUR 150 % (höchster Satz). Tests: `estg3b.test.ts` | — | — |
| C-06 | implementiert | Schnitt 4: Geldmodell `packages/domain/src/money/money.ts` (Cent-Integer, nie Float; EINE kaufmännische Rundung je Lohnart+Periode); zwei getrennte Grundlohn-Kappungen 50 €/h (Steuer) und 25 €/h (SV) mit separaten Ausgabefeldern; `employees.hourly_base_wage_cents` (Migration 0025). AK-Test 40 €/h → steuerfrei, aber beitragspflichtig (`money.test.ts`, `surcharge-report.itest.ts`) | Ohne gesetzten Grundlohn werden nur Minuten ausgewiesen, keine Beträge. | — |
| C-07 | implementiert | Schnitt 4: Kumulationsregeln im `estg3b.ts`-Docblock dokumentiert + testabgedeckt: Nacht kumuliert mit genau EINER Tagesklasse; Tagesklassen konkurrieren (150 > 125 > 50, Feiertag verdrängt Sonntag); night40/night25 partitionieren die Nacht (`estg3b.test.ts`) | — | — |
| C-08 | implementiert | Schnitt 4: `holidaysForLocation`/`isHolidayAtLocation` (Bundesland + Gemeinde-Schlüssel `fronleichnam`/`mariae_himmelfahrt`/`friedensfest` am Einsatzort, `work_locations.municipal_holiday_keys`, Migration 0026; bewusst keine amtliche Gemeindeliste); Pipeline bewertet je SCHICHT gegen den aufgelösten Einsatzort. Tests: `holidays-location.test.ts`, `work-location-holidays.itest.ts`, `surcharge-report.itest.ts` (BY vs. SN je Schicht) | Spec-AK nennt Hessen irrig als Land ohne Fronleichnam — fachlich falsch, gemeldet (findings Nr. 11); Kalender bildet die echte Rechtslage ab. | — |
| C-09 | implementiert | Schnitt 4: `stamp_events.work_kind` (Migration 0027; nur am `clock_in`, Korrekturen erben): Vollarbeit/Bereitschaftsdienst/Rufbereitschaft/Reisezeit. ArbZG: Bereitschaftsdienst = ARBEITSZEIT, Rufbereitschaft = RUHEZEIT (zählt nicht, verschiebt den Ruhezeit-Anker nicht, eigener Zähler `standbyMinutes`), Reisezeit wie Vollarbeit (dokumentierter Default). Eigene Payroll-Kategorie → eigene Lohnart + Faktor via Mapping (C-11); Rufbereitschaft ohne §-3b-Zuschläge. Tests: `work-kind.test.ts`, `work-kind.itest.ts` | Web-/Mobile-Erfassung bietet die Art noch nicht zur Auswahl an (API/Sync tragen sie); UI nachziehen (findings Nr. 7-Umfeld). | — |
| C-10 | implementiert | Schnitt 4: `arbzg/overtime.ts` (`summarizeOvertime`): ÜBERSTUNDEN über das Vertragsmaß (`contractualWeeklyMinutes`, neutraler Regelparameter, pro TV konfigurierbar; 0 = nicht konfiguriert → Zähler null) vs. MEHRARBEIT über `maxWeeklyMinutes` — zwei getrennte Zähler je Kalenderwoche im Stundenzettel (`overtimeWeeks`). Tests: `overtime.test.ts`, `overtime.itest.ts` (50-h-Woche: ohne TV nur Mehrarbeit, mit 38-h-TV zusätzlich 12 h Überstunden) | — | — |
| C-11 | implementiert | Schnitt 4: `payroll_mappings` (Migration 0028, RLS/FORCE; Upsert je Kategorie, AuditEvents `payroll_mapping.set/delete`); Lohnexport lädt das persistierte Mapping (kein Request-Body mehr); Admin-Endpoints `GET/PUT/DELETE /exports/payroll-mapping` + Admin-UI-Seite Lohnarten (Bewertungsart → Lohnartennummer, Faktor). AK-Itest: Änderung ohne Deployment wirksam (`payroll-mapping.itest.ts`) | Faktor wird als eigene CSV-Spalte mitgeführt — Minuten bleiben echte Minuten. | — |
| D-01 | implementiert | Kernzeit: `packages/domain/src/arbzg/core-time.ts` (CORE_TIME_UNCOVERED je Arbeitstag, Regelparameter coreTimeStart/EndMinute); Kappung: `accounts.service.ts` applyFlextimeCap (POST /accounts/flextime/cap, flextimeCapMinutes, protokollierter Buchungssatz source_type=flextime_cap); Tests: `core-time.test.ts`, `accounts-flextime.itest.ts` | Verfallsregel als Stichtags-Kappung abgebildet (dokumentiert). Rahmenzeit = vorhandenes Beschäftigungsfenster (allowedWork*). | M |
| D-02 | implementiert | Kontoart `annual_working_time` in der Konten-Engine (D-04-Rückverfolgbarkeit). Monatliche Fortschreibung Ist−Soll (`POST /accounts/annual/accrual`, idempotent; Ist = bewertete Arbeitszeit wie Lohnexport, Soll kalendergenau aus dem A-07-Modell via `sumTargetMinutes`); Plus-Kappung am Periodenende protokolliert (`POST /accounts/annual/cap`), Minus-Übertrag; Ampelstatus nur Self-Service (`GET /accounts/annual-status`). Parameter je TV/BV versioniert (ADR-0023); `annual-account.itest.ts`, `annual.test.ts` | Parametrierung per PO-Entscheidung 2026-12-24; Feiertage mindern das Soll noch nicht (Finding 45); Soll-Logik-Konsolidierung mit E-08 als Finding 44. | S |
| D-03 | fehlt | — (kein Wertguthaben-Begriff im Repo) | § 7b/7d SGB IV nicht abgebildet. | L |
| D-04 | implementiert | source_type/source_id sind beim Buchen PFLICHT (`packages/types/src/account.ts`, `accounts.service.ts`), erscheinen im Auszug; Test: `accounts-source.itest.ts` | — | S |
| E-01 | implementiert | Anspruchs-Engine: `packages/domain/src/vacation/entitlement.ts` (24 Werktage Mo–Sa, Umrechnung Basis×wpw/6, tagesgewichteter Verteilungswechsel, EINE Rundung auf Hundertstel); Profile: `employee_vacation_profiles`; Tests: `entitlement.test.ts`, `vacation.itest.ts` | — | L |
| E-02 | implementiert | Zwölftelung § 5 BUrlG mit Wartezeit § 4 (addMonths-Logik), Austritt 2. Hälfte nach Wartezeit = voller Anspruch, § 5 Abs. 2 Rundung ≥ 0,5; `entitlement.ts` (fullEmploymentMonths), `employees.hired_at/left_at` | — | L |
| E-03 | implementiert | Übertrag mit Mandanten-Stichtag (`vacation_settings.carryover_deadline`, Default 31.03.); Summary mit carryoverDays/ExpiresOn; `vacation.service.ts` | — | M |
| E-04 | implementiert | Hinweisversand POST /vacation/notices → append-only `vacation_notices` + Inbox-Benachrichtigung + Audit; Verfall NUR mit bis zum Stichtag zugestelltem Hinweis (Mitwirkungsobliegenheit); Test: `vacation.itest.ts` | — | L |
| E-05 | implementiert | Krankheit (approved, mit Attest-Flag) im bewilligten Urlaub: tagesmengenbasierte Nachgewährung + Audit `absence.sick_recredit`; `absence.service.ts`, `vacation.service.ts` | Attest = `certificate`-Flag am Antrag (eAU-Kopplung offen, Finding). | M |
| E-06 | teilweise | Statusfluss: `packages/domain/src/eau/eau.ts:1-35` + Tests `eau.test.ts`; Persistenz + Audit: `apps/api/src/eau/eau.service.ts:45-52` (`eau.request`) | Schnittstelle als Port vorhanden und protokolliert ✓; der tatsächliche Kassen-Abruf (zertifiziertes Gateway) ist bewusst extern und nicht angebunden. | M |
| E-07 | implementiert | 7 Abwesenheitsarten mit Flags reduces_vacation/paid/sv_relevant: `packages/domain/src/absence/type-policy.ts` (Defaults) + `absence_type_configs` (Mandanten-Override, auditiert); Kürzung via reductionTwelfths; Test: `absence-types.itest.ts` | Kürzungs-Defaults Elternzeit/Pflegezeit = ausgeübtes Gestaltungsrecht, konfigurierbar (Finding). | M |
| E-08 | implementiert | `ExportService.runKugEvidence(month)` + `POST /exports/kug-evidence` (admin): je Mitarbeitendem Soll (Arbeitszeitmodell), Ist (stamp_events, Kategorie work_time, Bewertung wie Lohnexport), Differenz, Abwesenheitstage nach Art (Urlaub/Krank/sonst. bezahlt/unbezahlt); protokollierter ExportJob kind `kug_evidence` mit Prüfsumme (`kug-evidence.itest.ts`) | BEWUSST ohne eigene Kug-Berechnung (Antragsverfahren extern); Soll ohne Feiertagsabzug — das Modell kennt keine Feiertage (Finding 40). Vertrauensarbeitszeit: Soll/Differenz leer. | M |
| E-09 | implementiert | Workflow mit Genehmiger + Audit (`absence.service.ts`); Freeze-Kopplung (Schnitt 5, `openItemsDecision`); Schnitt 7: Vertretung (`approver_delegations`, zeitlich begrenzt/widerrufbar, decide() mit Delegations-Gate, Audit mit actedForApproverId) + Eskalation (POST /absences/escalations/run: offene Anträge > N Tage und unaufgelöste Schichten → FK-Inbox, dedupliziert via notifications.subject_id, ADR-0019); Tests: `delegation-escalation.itest.ts` | Eskalationslauf ist API-getriggert, kein eingebauter Scheduler (Finding). | M |
| F-01 | fehlt | Bewusste Gegenstelle: `packages/domain/src/payroll/types.ts:1-11` (nur generisches CSV; DATEV-Layouts dürfen laut CLAUDE.md §9 nicht erfunden werden); `docs/compliance/DATEV-REFERENZ.md` ist Platzhalter | Natives LODAS-/Lohn-und-Gehalt-Format erfordert die OFFIZIELLE Schnittstellenbeschreibung → externe Abhängigkeit, siehe offene Frage 1. | L |
| F-02 | implementiert | Adapter-Registry `payroll/adapter.ts`: PayrollTargetAdapter serialisiert fertige Lohnzeilen; generic_csv als Default (identisch zum bisherigen CSV); `POST /exports/payroll?target=`, `GET /exports/payroll-targets`; AK-Beweis: neuer Adapter ohne Änderung an Bewertung/Mapping (`adapter.test.ts`) | SAP/Personio/Sage/Lexware-Adapter entstehen erst mit offiziellen Schnittstellenbeschreibungen (analog DATEV, CLAUDE.md §9). | S |
| F-03 | implementiert | Schnitt 5 (ADR-0020): `payroll_periods` (Migration 0029, RLS) mit Freigabekette open → employee_approved → manager_approved → frozen (Stufen nicht ueberspringbar, je Stufe AuditEvent); AK auf DB-EBENE: BEFORE-INSERT-Trigger sperrt Stempel in eingefrorenen Perioden (nur der Korrekturweg bleibt offen), eingefrorene Perioden sind unveraenderlich (kein Unfreeze); `stamp()`/`sync()` pruefen zusaetzlich den lokalen Abrechnungsmonat (409). Freeze blockiert bei unaufgeloesten Schichten. Tests: `periods.itest.ts` | Freigabekette je Periode personenbezogen (wer hat ausgeloest); personenscharfe Sammel-Freigabe je MA spaeter ergaenzbar (ADR-0020, neutral). Perioden-UI fehlt (nur API, findings Nr. 16). | — |
| F-04 | implementiert | Schnitt 5 (ADR-0020): zustandslose Retro-Differenz je zuvor eingefrorener Periode (Differenz zweier created_at-Kappungsstaende; `retroAggregates` in `export.service.ts`); Differenzzeilen mit `retro_period`-Spalte und EIGENER Differenz-Lohnart (`payroll_mappings.retro_lohnart`, Migration 0031; ohne Pflege offen gemeldet, nie vermischt). AK-Itest woertlich: Januar-Korrektur im Maerz → Differenz-Lohnart im Maerz-Export, Januar byte-identisch reproduzierbar (`retro-export.itest.ts`) | Differenzen entstehen aus EREIGNIS-Aenderungen; rueckwirkende REGELAENDERUNGEN gegenueber eingefrorenem Stand brauchen die Regelstand-Fixierung je Periode (B-10-Rest, findings Nr. 15). | — |
| F-05 | implementiert | Schnitt 5 (ADR-0020): Exportinhalt wird am ExportJob AUFBEWAHRT (Migration 0030, `content` + `data_cutoff`; `GET /exports/:id`); Lohnexport eingefrorener Perioden kappt bei `created_at <= frozen_at` (nach dem Korrektur-Abschluss) und ist damit dauerhaft byte-identisch reproduzierbar; Abwesenheiten kappen ueber `decided_at`. Snapshot-Itest inkl. Korrektur nach Freeze: `export-reproducible.itest.ts` | Byte-Identitaet gilt bei unveraendertem Regel-/Stammdatenbestand; der archivierte Inhalt ist der Byte-Anker (findings Nr. 9/15). | — |
| G-01 | implementiert | Append-only, hash-verkettetes Ledger (`apps/ledger`); breite Audit-Abdeckung (`audit-event.ts`); Regeländerungen sind seit Schnitt 2 DB-Objekte mit Audit + Neubewertung (B-08/B-10); Schnitt 7: alt→neu-Diff bei Stammdaten-Änderungen (PUT /admin/employees/:id, `audit-diff.ts`, Test `employee-update.itest.ts`); `work_time_model.create` ist auditiert (alter Vermerk überholt) | Diff-Muster bisher am Employee-Pfad; weitere Update-Pfade können `auditDiff` übernehmen (Finding). | M |
| G-02 | implementiert | Kein DELETE/UPDATE per Trigger (`zeitvault_append_only`, Tests `append-only.itest.ts`, `accounts.itest.ts`); Storno = Revisions-/Gegenbuchungsmuster: neues Event mit `corrects_event_id` + Pflicht-Grund, Original bleibt byte-identisch bestehen, Akteur/Zeitpunkt im AuditEvent (Tests `correction-closure.itest.ts`, `export-reproducible.itest.ts`) | ABWEICHUNG ZUR AK GEMELDET (Finding 31): `voided_at/voided_by/void_reason` als UPDATE am Original kollidieren mit Kern-Invariante 1 (append-only); die Felder existieren fachlich äquivalent als corrects-Verweis + Grund + Audit (wer/wann). PO-Entscheidung, ob zusätzlich eine abgeleitete Void-Sicht gewünscht ist. | M |
| G-03 | implementiert | 2-Jahre-MiLoG-Klasse (`milog_2y`), Policy PRO DATENART (`DATA_CATEGORY_CLASSES`), „längste zutreffende Frist"-Auflösung (`resolveRetentionForCategories`); block() nimmt Datenarten; Tests: `retention.test.ts`, `retention.itest.ts` | — | M |
| G-04 | implementiert | GET /reports/recording-gaps: verspätete Aufzeichnungen (created_at > occurred_at + 7 Tage, Verzug in Tagen) + unaufgelöste Schichten > 7 Tage (ADR-0019); Test: `recording-gaps.itest.ts` | — | S |
| G-05 | implementiert | Rolle `auditor` (read-only): GoBD-Prüfexport frei wählbarer Zeitraum + Export-Liste/-Abruf + Compliance-Reports; KEINE Schreibrechte; Test: `auditor-role.test.ts` + H-02-Matrix | — | M |
| G-06 | implementiert | GET /rules/statement?asOf: systemseitig generierter Regelstand pro Stichtag (deterministisches Markdown + Prüfsumme; Ebene/Referenz/Geltungsbereich/Parameter; Gesetzes-Baseline benannt); Test: `rules-statement.itest.ts`; statische Doku `VERFAHRENSDOKUMENTATION.md` bleibt der Rahmen | Zeigt den heutigen Wissensstand; eingefrorene Perioden: `loadActiveRuleSets(asOf)` (ADR-0022). | M |
| H-01 | implementiert | Auswertungsverbot je Mandant (`analytics_settings.individual_evaluation`, GET/PUT /admin/analytics-settings, auditiert); deaktiviert: keine personenbezogenen Dashboard-Listen, k-Anonymität k ≥ 5 für Aggregat-KPIs; Test: `dashboard-privacy.itest.ts` | Compliance-Pflichtreports (ArbZG-Verstöße) bewusst nicht unterdrückt (dokumentiert). | M |
| H-02 | implementiert | Vollständige getestete Berechtigungsmatrix je Endpunkt (133 Routen, exakter Soll/Ist-Abgleich der Rollen-Metadaten): `permission-matrix.test.ts`; Lohndaten-Minimierung: Lohnexport + Zuschlagsreport nur Administration (FK sieht keine Lohndaten) | — | M |
| H-03 | implementiert | Rolle `works_council` mit GENAU einer Route: `GET /reports/violations-summary` (admin + works_council; Matrix-Test erzwingt die Exklusivität). Aggregierte Verstoßzahlen je Orgeinheit/Verstoßart (findingCount, affectedEmployees) OHNE Einzelleistungsdaten; k-Anonymität wie H-01: Einheiten < 5 Mitglieder erscheinen nur in der Gesamtzeile (`violations-summary.itest.ts`) | Zuschnitt (aggregiert statt Einzelverstöße) per PO-Entscheidung; Rollenvergabe über Keycloak-Token wie bei auditor (G-05). | S |
| H-04 | implementiert | Art.-15-Export GET /retention/employees/:id/gdpr-export: Stammdaten + alle personenbezogenen Datenarten, Zugriff protokolliert (gdpr.export); Test: `gdpr-export.itest.ts` | — | M |
| H-05 | implementiert | Self-Host/EU + TLS: `infra/docker/*`; Doku: `docs/compliance/DSGVO.md`, `DSFA.md`, `VVT-ROPA.md`, **`AVV-VORLAGE.md`** (Art.-28-Vorlage, keine Rechtsberatung), **`TOM.md`** (Art. 32, verbindliche at-rest-Vorgabe: Cloud-Volumes/S3-SSE bzw. LUKS/dm-crypt im Self-Host, verschlüsselte Backups) + Inbetriebnahme-Checkliste im Self-Host-Runbook | Anlage 2 (Subunternehmerliste) ist je Einsatz zu befüllen (Finding 36). | M |
| I-01 | implementiert | POST /exports/accruals: offene Urlaubstage × Tagessatz + Überstundensaldo × Stundensatz zum Stichtag, Cent-Integer, protokollierter ExportJob (`accrual_basis`) mit Prüfsumme; ohne Bewertungsgrundlage Mengen OHNE Betrag; Test: `accruals.itest.ts` | Tagessatz = Stundensatz × Wochenminuten/Arbeitstage (vereinfachte Bewertung, Finding). | M |
| I-02 | implementiert | Orgeinheiten als Entität (`org_units`, Zuordnung employees.org_unit_id, /admin/org-units, auditiert); Verstoßreport filtert nach Zeitraum + Orgeinheit + Verstoßart (Finding-Code); Test: `org-unit-violations.itest.ts` | Zuordnung ohne Historie (Stichtagszuordnung, Finding). | S |
| I-03 | implementiert | Projekte tragen `cost_center`/`cost_object`, Mitarbeitende eine Default-Kostenstelle (Migration 0043); Lohnexport splittet work_time-Minuten nach Projektbuchungen (gekappt aufs bewertete Volumen), Rest auf Default-KST; neue CSV-Spalte `kostentraeger` (`payroll-costcenter.itest.ts`) | Retro-Differenzzeilen (F-04) bleiben bewusst ungesplittet (Finding 34). | S |
| I-04 | nicht auffindbar | — | Kein FuE-Bezug im Repo gefunden. (Prio K.) | M |
| J-01 | implementiert | RLS mit FORCE auf allen Mandantentabellen: z. B. `0001_stamping.sql`, `0017_terminals.sql:18-23`, `0018_employee_photos.sql`; Tests: `rls.itest.ts`, `absence-rls.itest.ts`, `terminal.itest.ts:20-58` | Cross-Tenant-Zugriff scheitert auf Query-Ebene, nachweislich getestet (auch WITH CHECK). | — |
| J-02 | implementiert | OIDC gegen Keycloak: `apps/api/src/auth/token-verifier.ts:28-56` (Issuer/Audience/RS256); Web-PKCE: `apps/web/src/lib/oidc.ts`; Tests: `claims.test.ts`, `me.itest.ts` | SSO über Keycloak (OIDC nativ; SAML über Keycloak-Brokering, ADR-0008). | — |
| J-03 | implementiert | SCIM-2.0-Endpunkt `/api/scim/v2` (ServiceProviderConfig, Users: Create/Read/Filter/Patch/Delete) mit mandantengebundenem Bearer-Token (nur Hash, RLS-konformer Lookup, Admin-Verwaltung auditiert). `employeeNumber` Pflicht (Export-Anker); `active=false`/DELETE setzen NUR `left_at` (kein Hard-Delete, Kern-Invariante 4). Doku [`api/SCIM.md`](api/SCIM.md); `scim.itest.ts` (7 Tests inkl. RLS) | userName↔OIDC-Subject-Korrelation ist IdM-Konfiguration (Finding 41); kein Group-Provisioning (Rollen via OIDC). | M |
| J-04 | implementiert | URI-Versionierung: kanonisch `/api/v1/...` (NestJS enableVersioning, NEUTRAL+'1'); unversionierter Alias übergangsweise; OpenAPI-Version aus `package.json` (1.0.0); Politik `docs/api/VERSIONIERUNG.md` (additiv in v1, Breaking nur als /v2 mit ≥ 12 Monaten Parallelbetrieb); Web/Mobile auf v1 umgestellt; live verifiziert (health 200/200, v9 404) | — | M |
| J-05 | teilweise | Automatisiertes WCAG-2.1-AA-Audit (axe) der 7 Mitarbeiter-Seiten in Light+Dark: `apps/web/a11y/audit.mjs`; gefundene Kontrast-Verstöße zentral behoben (Token `--ink-faint`, Kiosk-Buttons) → 0 axe-Verstöße; Verfahren: `docs/compliance/BARRIEREFREIHEIT.md` | Der automatisierbare Teil ist erfüllt; die AA-Konformitätsaussage braucht das externe MANUELLE Audit (Screenreader, Tastatur, Reflow) — Finding 38. | M |
| J-06 | implementiert | `infra/docker/docker-compose*.yml`, `install.sh`/`install.ps1`, `docs/DEPLOY-*.md`; ADR-0010 | Self-Hosted ist ein Kernbetriebsmodell (AK hat kein Testkriterium; CI baut die Images). | — |
| K-01 | implementiert | Schnitt 1: Speicherung UTC ✓, Bewertung in der Einsatzort-Zeitzone (`packages/domain/src/localtime/localtime.ts`, `day-view.ts`; alle Services auf lokale Abrechnungstage umgestellt). DST-AK-Tests: `localtime.test.ts`/`shifts.test.ts` (Schicht 22:00–06:00 → 7 h bzw. 9 h) und Service-Level `stamping-shifts.itest.ts` gegen die echte DB. Nachtrag: Wanduhr-Eingaben nur über `instantFromLocal` (Frühjahrslücke → Fehler, Herbst-Doppelstunde → explizite Auflösung; `localtime.ts` + Tests). | — |
| K-02 | implementiert | Schnitt 1: Schichtfolgen-Validierung, Nachtschicht = EINE Schicht, Abrechnungstag = lokaler Tag des Schichtbeginns (ADR-0018). Schnitt 5: Zuordnungsregel KONFIGURIERBAR als neutraler Regelparameter `monthBoundaryAllocation` ('shift_start' = explizit beschlossener Standard | 'minute_split' = minutengenaue Splittung an der lokalen Monatsgrenze, `allocateWorkMinutesByMonth`); Lohnexport wendet die Regel je Schicht an. AK-Itest woertlich: 31.01. 22:00 - 01.02. 06:00 → Standard 480 min Januar; per TV 120/360 (`k02-allocation.itest.ts`, `month-allocation.test.ts`) | — | — |
| K-03 | implementiert | Schnitt 1: werktägliche Lesart = Schicht-/Abrechnungstags-Bewertung (`day-view.ts` + Tests: Nachtschicht zählt zum Tag des Schichtbeginns; Ruhezeit schichtübergreifend über die Kalendertagsgrenze); kalendertägliche Lesart = `sliceIntervalByLocalDay` (`localtime.ts` + DST-feste Tests) als Grundlage der Zuschlags-Splittung. Beide Lesarten testabgedeckt. | — |
| K-04 | implementiert | Schnitt 4: Zuschlagssplittung minutengenau an ECHTEN Instants über Mitternacht und DST (`estg3b.ts`); reale Pipeline-Itests: DST-Frühjahrsnacht 28./29.03. (7 reale Stunden, 0–4-Fenster real 3 h), Prüfstein So 22 – Mo 06; Summeninvariante (jede Minute genau eine Nacht- und eine Tagesklasse) | — | — |
| K-05 | implementiert | Kantenfall-Tests `packages/domain/src/arbzg/calendar-edges.test.ts`: Woche 53/2026 bleibt über den Jahreswechsel EINE Kalenderwoche (Wochensumme, `weekStartOf`-Property über 6 Jahre inkl. Schaltjahre), 29.02. in Datumsarithmetik und lokalen Tagesscheiben, Silvesterschicht unter `shift_start`/`minute_split` mit Summeninvariante (Property) | Wochen werden über ihren Montag (`weekStart`) identifiziert, nicht über Wochennummern — die Woche-53-Jahreszugehörigkeits-Ambiguität ist damit konstruktiv ausgeschlossen. | M |
| K-06 | implementiert | Schema-Review: durchgängig timestamptz ✓. Schnitt 1: Einsatzort-Entität mit IANA-Zeitzone (ADR-0016; `work_locations` + Historie, Migration 0019, RLS-Test `work-location-rls.itest.ts`), Auflösung Übersteuerung > Zuordnung > Mandanten-Default (`work-location.service.ts` resolve; KEIN stiller Fallback — fehlender Default wirft, Default ist Pflicht-Stammdatum, Seed legt ihn an), Bewertung gegen die aufgelöste Zeitzone in Stempeln/Heute/Report/Export/Dashboard. | — |

Status-Zählung (79 Anforderungen; Stand nach Schnitt 15, 2026-12-24): implementiert 74 (Schnitte 0–13 wie zuvor; D-02 aus Schnitt 15) · teilweise 2 (E-06 [Kassen-Abruf bewusst extern], J-05 [automatisiertes axe-Audit grün; manuelles AA-Audit extern, Finding 38]) · fehlt 2 (D-03 Wertguthaben [Scope-Entscheid + Fachkonzept ausstehend], F-01 DATEV [blockiert: offizielle Schnittstellenbeschreibung fehlt]) · widerspricht 0 · nicht auffindbar 1 (I-04, Prio K). Nebenbefunde: [`findings.md`](findings.md).

---

## 1. Architektur-Blocker (nicht additiv nachrüstbar)

**BL-1: Kein lokaler Zeit-/Einsatzort-Begriff — Bewertung hängt am UTC-Kalendertag.**
Der „Arbeitstag" ist an drei unabhängigen Stellen als UTC-Datumsfenster codiert
(`stamping.service.ts:31-40`, `reporting.service.ts:28-37,190`,
`export.service.ts:225`), und es existiert keine Entität, die eine Zeitzone oder
ein Bundesland trägt. K-01/K-03/K-06 (lokale Bewertung), C-08 (Feiertag je
Einsatzort) und B-03 (Kalendertagsgrenze) sind dagegen nicht anbaubar: Der
Tagesbegriff muss einmal zentral definiert (Einsatzort → IANA-Zeitzone →
lokaler Tagesschnitt) und alle Verbraucher darauf umgestellt werden. Bestehende
Auswertungen ändern dabei ihr Ergebnis → bewusster Migrationsschritt, kein Add-on.

**BL-2: Tagesgebundene Stempel-Validierung macht Nachtschichten unmöglich.**
`stamp()` validiert den Statuswechsel ausschließlich gegen die Ereignisse des
UTC-Tages des neuen Stempels (`stamping.service.ts:96-108`); `foldStampDay`
wirft bei einem `clock_out` ohne `clock_in` am selben Tag (`fold.ts:67-70`).
Folge: Ausstempeln nach Mitternacht → 409. Das ist kein fehlendes Feature,
sondern eine aktive Sperre im Kernfluss (betrifft Erfassung, Offline-Sync,
Korrekturen UND alle tagesfaltenden Auswertungen). Die Validierung muss auf
„offene Schicht des Mitarbeiters" umgestellt und die Faltung schichts- statt
tagesbasiert werden — Grundlage für K-02/K-03/A-01 und die Zeitscheiben der
Zuschläge.

**BL-3: Regel-Engine ist einlagig, zustandslos und im Code verdrahtet.**
Ein einziges aktives Paket pro Datum, still ausgewählt
(`rule-packages.ts:34-47`), als Code-Konstante. B-08 (TV-Bindung), B-09
(Layering + Günstigkeitsprinzip mit Konfliktfehler), B-10 (mandantenseitige,
versionierte Regelsätze + Reprocessing), B-01/B-04/B-06/B-11 (perioden-
übergreifende Durchschnitte/Zähler) verlangen: persistente Regelsätze je
Mandant/Gruppe mit Quelle und Gültigkeit, eine Auflösungsschicht mit
definierter Fehlerlogik und Bewertungsläufe über Zeiträume statt Einzeltage.
Das ist ein Umbau des Engine-Kerns, kein weiteres Regelpaket.

**BL-4: Geschlossene Enums an allen lohnrelevanten Erweiterungspunkten.**
`SurchargeKind` (3 Arten, `surcharge/types.ts:10`), `account_kind` (3 Konten,
DB-Enum), `PayrollCategory` (4, `payroll/types.ts:13`), `absence_type` (3,
DB-Enum). Jede C-/D-/E-Anforderung (40 %-Regel, 150 %-Tage, Bewertungsarten,
Jahres-/Wertguthabenkonto, neue Abwesenheitsarten mit Flags) erzwingt heute
Schema- UND Codeänderung. Nachrüstbar nur über konfigurierbare Kataloge
(Bewertungsarten, Lohnarten, Kontoarten, Abwesenheitsarten je Mandant) — das
ändert Datenmodell und Bewertungspfad.

**BL-5: Es gibt kein Geldmodell.**
Nirgends im System existiert ein Geldbetrag. C-06 (50 €/25 €-Grenzen, zwei
Ausgabefelder), I-01 (Rückstellungen), C-11 (Lohnarten sinnvoll) brauchen eine
Grundsatzentscheidung zur Repräsentation (DB `numeric`, im Code Dezimal-String/
Cent-Integer — niemals Float, Spec-Verbot) BEVOR der C-Schnitt beginnt.

**BL-6: Bruchminuten (Float-Dauern) in der Kernberechnung.**
`intervalMinutes` liefert `ms / 60000` ungerundet (`arbzg/engine.ts:13-19`) —
bei sekundengenauen Stempeln entstehen Float-Minuten, die durch alle Summen
laufen (verstößt gegen „Zeitdauern niemals als Float"). Zusammen mit B-12 muss
die Politik „erst bewerten, dann runden" mit definiertem Rundungspunkt einmal
zentral festgelegt werden — bevor Zuschläge auf diesen Werten rechnen.

**BL-7: Kein Periodenbegriff (Abrechnungsmonat).**
Freeze (F-03), Retro-Differenzen (F-04), reproduzierbarer „Datenstand" (F-05),
K-02-Monatszuordnung und E-09-Eskalation „vor Cut-off" referenzieren alle eine
Abrechnungsperiode mit Lebenszyklus (offen → in Freigabe → eingefroren), die es
nicht gibt. Nachträgliches Einziehen ist Schema- und Prozessänderung zugleich.

---

## 2. Umsetzungsplan in Schnitten (mit Abhängigkeiten)

Deckungsgleich mit der vorgegebenen Phase-2-Reihenfolge; keine Abweichung nötig.
**Schnitt 0 (B-02) wurde am 2026-07-08 genehmigt und umgesetzt** (strikte
Schwellen, Satz 2 + 3, Netto-Bezugsgröße) — siehe Tabellenzeile B-02.

**Schnitt 1 — Fundament (K-01, K-06, K-02/K-03-Basis, A-04, G-01; plus B-12-Basis, A-03).**
Einsatzort-Entität (IANA-Zeitzone, Bundesland; Zuordnung Mitarbeiter↔Einsatzort
mit Gültigkeit) · zentrale Abstraktion „lokaler Arbeitstag" (ersetzt UTC-dayWhere
überall) · Schicht- statt Tagesfaltung + Stempel-Validierung gegen offene
Schicht (macht Nachtschichten erfassbar) · DST-Tests (K-01-AK) ·
Integer-Minuten + zentrale Rundungsstelle (BL-6, Basis B-12) · `late_entry`
+ Pflicht-reason (A-03) · Audit-Lücken schließen (alt→neu-Payload, fehlende
Trails wie work_time_models; A-04/G-01 sind größtenteils vorhanden — Deltas).
Abhängig von: Antworten auf Fragen 4, 7. Alles Weitere hängt hieran.

**Schnitt 2 — Engine-Struktur (B-08, B-09, B-10).**
Persistente, mandantenfähige Regelsätze (DB) mit valid_from/valid_to und Quelle
(law/collective_agreement/works_agreement/individual) · `collective_agreement`-
Entität, Aktivierungszwang für Abweichungen (B-08) · Auflösungsschicht mit
Günstigkeitsprinzip und explizitem Konfliktfehler (B-09) · Bewertungslauf über
Zeiträume (Grundlage für Durchschnitte) · Reprocessing-Gerüst, das Neubewertungen
als Läufe protokolliert (Differenz-ERZEUGUNG kommt erst mit F-04/Schnitt 5).
Abhängig von: Schnitt 1 (lokaler Tag), Frage 5.

**Schnitt 3 — Regeln (B-01, B-03..B-07, B-11..B-13; B-02 bereits in Schnitt 0 erledigt).**
B-01/B-04 Ausgleichsdurchschnitte (konfigurierbar Monate/Wochen; Nachtarbeitnehmer kürzer)
· B-03 live verdrahten + 10h-Ausnahme · B-05 zweite Nachtzeit-Definition ·
B-06 Sonntagszählung + Ersatzruhetag-Fristen · B-07 Geburtsdatum + JArbSchG-
Paket (Frage 8) · B-11 Wochenmax parallel, je Mitarbeitergruppe · B-12
Rundungsmodus je Mandant + Audit-Sichtbarkeit · B-13 FK-Benachrichtigung.
Abhängig von: Schnitt 2 (Regelmodell), Schnitt 1 (Tagesbegriff, Gruppen).

**Schnitt 4 — Zuschläge (C-01..C-11 inkl. C-03a/C-04a, K-04).**
Zeitscheiben-Pipeline aus echten Stempeln (Schnitt 1) in lokaler Zeit →
Zuschlags-Engine · Regelmodell erweitern: bedingte Fenster/Fortwirkungen
(C-02, C-03a, C-04a als EINE Mechanik „Fenster 0–4 Uhr Folgetag bei Aufnahme
vor 0 Uhr"), Sondertage mit Teiltagsbeginn (C-04/C-05), Kumulationsmatrix (C-07)
· Geldmodell (BL-5)
+ Grundlohngrenzen mit getrennten Feldern steuerfrei/SV-frei (C-06) ·
Feiertagskalender an Einsatzort binden + Gemeinde-Ausnahmen (C-08) ·
Bewertungsarten-Katalog (C-09) · Mehrarbeit/Überstunden-Zähler (C-10) ·
Lohnartenmapping persistieren + Admin-UI (C-11). K-04-Tests auf reale Pipeline.
Abhängig von: Schnitte 1–3; Fragen 3, 9.

**Schnitt 5 — Periode, Freeze, Retro (F-03, F-04; F-05-Härtung, E-09-Kopplung, K-02-Regel).**
Perioden-Entität mit Freigabekette MA→FK→HR (F-03) · DB-Sperre für eingefrorene
Zeiträume (Trigger analog Append-only) · Retro: Korrektur nach Freeze erzeugt
Differenzbuchung im Folgemonat, Ursprungsmonat reproduzierbar (F-04, nutzt
Reprocessing aus Schnitt 2) · Exportinhalt aufbewahren/Datenstand fixieren
(F-05) · K-02-Zuordnungsregel konfigurierbar, ohne stillen Default (Frage 6) ·
E-09: offene Anträge blockieren Freeze oder erzwingen dokumentierte Entscheidung.
Abhängig von: Schnitt 1 (Audit), Schnitt 2 (Reprocessing), Schnitt 4 (Lohnarten
für Differenzbuchungen).

**Schnitt 6 — Rest nach Prio (M vor S vor K).**
M: Urlaubs-Engine E-01..E-05, E-07 (Arten+Flags) · D-01 (Kappung/Verfall als
Buchungssätze), D-04 (source befüllen) · G-03 (MiLoG-Klasse, je Datenart),
G-04 (7-Tage-Report), G-05 (auditor-Rolle + Prüfexport) · H-01 (Auswertungs-
verbot + k≥5, inkl. Dashboard), H-02 (Matrix-Tests), H-04 (Art.-15-Export) ·
I-01 (Rückstellungen; braucht Geldmodell), I-02 (Orgeinheit/Filter) · F-01
(sobald DATEV-Spec vorliegt — Frage 1).
S: D-02, D-03, E-06 (Gateway-Adapter), E-08, F-02 (Adapter-Interface), G-06,
H-03, H-05 (AVV/at-rest), I-03, J-03, J-04 (v1), J-05, K-05.
K: I-04.

---

## 3. Offene fachliche Fragen

> **Antworten vom 2026-07-08 (Go-Freigabe) sind eingearbeitet:** B-02-Semantik
> bestätigt und als Schnitt 0 vorgezogen (inkl. § 4 Satz 2 + 3); Einsatzort →
> ADR-0016; Ereignisquelle/Projektion → ADR-0017; Abrechnungstag vs. Splittung →
> ADR-0018; Geld = `numeric`/Decimal (nie `number`), Rundung erst am Ende je
> Lohnart+Periode (B-12), Sekunden→Minuten ist eine Rundungsregel unter B-12;
> BL-4 über mandantenbezogene Referenztabellen mit geseedeten gesetzlichen
> Arten (keine freien Strings); H-01 umfasst auch das Admin-Dashboard;
> Geburtsdatum für B-07 freigegeben; F-01: offizielle DATEV-Spezifikation wird
> beschafft — bis dahin kanonische Lohnartensätze + Adapter-Interface bauen,
> KEIN DATEV-Layout. Spec-Nachtrag C-03a/C-04a aufgenommen (79 Anforderungen).
> Die ursprünglichen Fragen bleiben unten zur Nachvollziehbarkeit stehen.

1. **F-01 / DATEV:** CLAUDE.md §9 verbietet, DATEV-Feldlayouts zu erfinden; die
   offizielle Schnittstellenbeschreibung (LODAS bzw. Lohn und Gehalt,
   Bewegungsdaten) liegt nicht in `docs/compliance/` vor. Wer beschafft sie, und
   gibt es einen DATEV-Testmandanten für das AK? Bis dahin bleibt F-01 blockiert
   (der generische Export bleibt Zwischenstand).
2. **B-02-Grenzen:** Die bestehende Implementierung+Tests behaupten „ab 6:00 h →
   30 min, ab 9:00 h → 45 min"; das AK (und mein Verständnis von § 4 ArbZG:
   „mehr als") verlangt 6:00→0 und 9:00→30. Ich werde auf die AK-Semantik
   umstellen — bitte bestätigen. Und: darf ich diesen Fix vorziehen (vor
   Schnitt 1), da er aktive Fehlbewertungen produziert?
3. **Geldrepräsentation (C-06/I-01):** Mein Vorschlag: DB `numeric(12,2)` bzw.
   Cent-genau, im Code Dezimal-Strings mit einer kleinen Money-Hilfsschicht
   (keine Floats, keine Binär-Dezimal-Konvertierung). Einverstanden, oder gibt
   es eine Vorgabe (z. B. Cent-Integer)?
4. **Einsatzort-Modell (K-06/C-08):** Reicht ein Einsatzort je Mitarbeiter mit
   Gültigkeitshistorie (Standardfall), oder muss der Einsatzort je Zeiteintrag
   übersteuerbar sein (Bau/Montage: mehrere Orte am selben Tag, ggf. mit
   unterschiedlichen Feiertagen)? Das entscheidet über das Datenmodell in
   Schnitt 1.
5. **Branchen-Ausnahmen (B-03 10 h-Ruhezeit, B-05 Bäcker 22–5):** Abbildung als
   Regelsatz-Parameter je Mandant/Mitarbeitergruppe mit TV-Referenzpflicht
   (B-08) — okay? Oder gibt es eine definierte Branchenliste, die das System
   kennen soll?
6. **K-02-Konfiguration:** AK verlangt „kein impliziter Default". Heißt das:
   Pflichtwahl bei Mandanten-Einrichtung (System verweigert Periodenrechnung
   ohne getroffene Wahl)? Und gilt die Wahl mandantweit oder je
   Mitarbeitergruppe/TV?
7. **Doppelmodell stamp_events / time_entries:** Für die Zeitscheiben-Pipeline
   plane ich, Zeitscheiben aus `stamp_events` abzuleiten (dort passiert die
   reale Erfassung) und `time_entries` darauf zu konsolidieren. Alternativ
   bleiben beide parallel. Präferenz?
8. **B-07 / Geburtsdatum:** JArbSchG-Automatik erfordert das Geburtsdatum als
   neues Stammdatum (personenbezogen; Datensparsamkeit bisher bewusst schlank).
   Einverständnis zur Aufnahme (nur Datum, Zweckbindung dokumentiert)?
9. **Rechtsstände/Zahlenwerte:** Ich übernehme sämtliche Sätze, Fenster und
   Grenzen (25 %/40 %/50 %/125 %/150 %, 50 €/25 €, Fristen) EXAKT aus dem
   Spec-Dokument als Testreferenz und aktualisiere nichts eigenmächtig —
   Bestätigung genügt.
10. **H-01-Reichweite:** Gilt das Auswertungsverbot auch für das bestehende
    Admin-Dashboard (Feed „Letzte Stempelungen" ist personenscharf) und den
    Verstoßreport? Dann schaltet das Flag diese Ansichten auf aggregiert/
    anonymisiert (k ≥ 5) um — das verändert bestehende Funktionen sichtbar.
