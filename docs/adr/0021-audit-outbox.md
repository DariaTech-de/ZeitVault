# ADR-0021: Transaktionale Audit-Outbox für den Ledger-Versand
**Status:** Akzeptiert – 2026-11-04

## Kontext

Kern-Invariante 2 verlangt für jede lohn-/sicherheitsrelevante Aktion ein
unveränderliches AuditEvent im getrennten, hash-verketteten Ledger-Service
(ADR-0006). Bisher sendet `AuditClient.append` das Ereignis per HTTP **nach**
dem Commit der Geschäftstransaktion direkt an den Ledger. Daraus folgen zwei
Fehlerbilder (findings Nr. 10/17):

1. Ist der Ledger nicht erreichbar, wirft `append` — der Aufrufer meldet dem
   Nutzer einen Fehler, obwohl die Geschäftsänderung bereits dauerhaft
   gespeichert ist, und das AuditEvent ist **endgültig verloren** (die
   Invariante verletzt sich im Fehlerfall leise).
2. Mit dem Perioden-Freeze (ADR-0020) hängen Cut-off und Retro-Kette an der
   Vollständigkeit des Ledgers; eine stille Lücke ist dort nicht mehr
   tolerierbar.

## Entscheidung

1. **Durable Outbox in der Anwendungs-DB:** `AuditClient.append` schreibt das
   Ereignis zuerst in die Tabelle `audit_outbox` (gleiche Datenbank wie die
   Geschäftsdaten; `seq`-Identität als strikte Versandreihenfolge). Erst wenn
   dieser Schreibvorgang fehlschlägt, wirft `append` — ein persistiertes
   Outbox-Ereignis geht nie wieder verloren.
2. **Versand entkoppelt, Reihenfolge strikt:** Ein Relay
   (`AuditOutboxRelay`) versendet unversandte Zeilen in `seq`-Reihenfolge an
   den Ledger und markiert sie mit `dispatched_at`. Beim ersten Fehlschlag
   stoppt der Lauf (kein Versand außer der Reihe — die `prev_hash`-Kette des
   Ledgers ordnet nach Ankunft); Fehler werden je Zeile gezählt
   (`attempts`, `last_error`) und beim nächsten Lauf erneut versucht. Im
   Normalbetrieb stößt `append` nach dem Einfügen sofort einen Versandlauf
   an (Best-Effort) — der Ledger bleibt damit nahezu in Echtzeit.
3. **Optionale Transaktionskopplung:** `append(event, q?)` nimmt optional die
   laufende Geschäftstransaktion entgegen und schreibt die Outbox-Zeile darin
   — Geschäftsdaten und AuditEvent werden dann ATOMAR persistiert (schließt
   auch das Restfenster „Commit erfolgt, Prozess stirbt vor append"). In dem
   Fall versendet ausschließlich das Relay (nie vor dem Commit). Bestehende
   Aufrufstellen werden schrittweise auf die Transaktionskopplung migriert;
   bis dahin gilt der Durable-First-Pfad.
4. **RLS mit Relay-Gate:** `audit_outbox` führt `tenant_id` mit RLS+FORCE
   (Kern-Invariante 3). Das Relay arbeitet mandantenübergreifend über ein
   EXPLIZITES, dokumentiertes Gate (`app.audit_relay = 'on'`,
   Transaktions-lokal gesetzt, nur Lesen/Markieren); Einfügen bleibt strikt
   mandantengebunden.

## Begründung

- Die Outbox liegt in derselben Datenbank wie die Geschäftsdaten: Ihre
  Persistenz ist so verlässlich wie die Änderung selbst; „Änderung ohne
  Audit-Ereignis" ist ab Einfügen der Outbox-Zeile ausgeschlossen.
- Der getrennte Ledger-Service bleibt die Vertrauensgrenze (ADR-0006): Die
  Outbox ist eine VERSANDWARTESCHLANGE, kein zweiter Audit-Trail; die
  Manipulationsevidenz entsteht weiterhin ausschließlich im Ledger
  (hash-verkettete Ankunftsreihenfolge).
- Strikte `seq`-Reihenfolge mit Stopp beim ersten Fehler haelt die
  Ledger-Reihenfolge deterministisch und macht Nachlieferungen erklaerbar.

## Konsequenzen

**Positiv:** Ledger-Ausfall verliert keine Ereignisse mehr und bricht keine
Nutzeraktionen mehr ab; Freeze/Retro (ADR-0020) stehen auf nachlieferbarer
Vollständigkeit; Versand ist beobachtbar (attempts/last_error).

**Negativ:** Der Ledger ist im Fehlerfall nachlaufend (eventual consistent);
Verifikationen, die Echtzeit-Vollständigkeit erwarten, müssen die Outbox-Tiefe
berücksichtigen. Bis zur Migration aller Aufrufstellen auf die
Transaktionskopplung bleibt ein kleines Crash-Fenster zwischen
Geschäfts-Commit und Outbox-Einfügen (dokumentiert, schrittweise zu
schließen).

**Neutral:** Ein spaeterer Wechsel des Versandkanals (z. B. BullMQ/Valkey)
aendert nur das Relay, nicht das Outbox-Modell.

## Betrachtete Alternativen

- **Synchroner Versand mit Retry im Request:** verworfen — blockiert
  Nutzeraktionen bei Ledger-Störung und verliert Ereignisse bei
  Prozessabbruch endgültig.
- **Kompensation (periodischer Abgleich App-Daten vs. Ledger):** verworfen —
  erkennt Lücken nur heuristisch und kann verlorene Payloads nicht
  rekonstruieren; die Outbox verhindert die Lücke statt sie zu suchen.
- **Direktes Schreiben der App in die Ledger-DB (gleiche Transaktion):**
  verworfen — hebt die Vertrauensgrenze aus ADR-0006 auf (die Anwendung
  dürfte ihren eigenen Audit-Trail schreiben/manipulieren).

## Verweise

- ../ARCHITEKTUR.md Paragraf 9 (Audit-Ledger), Paragraf 8 (GoBD)
- [ADR-0006](0006-audit-ledger-append-only.md) (Ledger append-only,
  hash-verkettet)
- [ADR-0020](0020-abrechnungsperiode-freeze-retro.md) (Freeze/Retro setzen
  Ledger-Vollständigkeit voraus)
