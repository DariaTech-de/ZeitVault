# Vorlage: Auftragsverarbeitungsvertrag (AVV) nach Art. 28 DSGVO

> **VORLAGE** – Dieses Dokument ist eine von DariaTech bereitgestellte
> Vertrags-VORLAGE für den Cloud-/SaaS-Betrieb von ZeitVault. Platzhalter
> stehen in `[eckigen Klammern]` und sind vor Verwendung je Kunde zu
> befüllen. **Diese Vorlage ersetzt keine Rechtsberatung**; vor Abschluss
> ist eine juristische Prüfung durch die Vertragsparteien erforderlich.
> Im Self-Hosted-Betrieb findet keine Auftragsverarbeitung durch
> DariaTech statt; ein AVV ist dort nur mit etwaigen eigenen
> Unterauftragnehmern des Betreibers zu schließen.

## Vertragsparteien

- **Verantwortlicher** (Auftraggeber): `[Firma, Anschrift, Vertretung]`
- **Auftragsverarbeiter** (Auftragnehmer): DariaTech `[Rechtsform, Anschrift, Vertretung]`

## § 1 Gegenstand und Dauer der Verarbeitung

Der Auftragnehmer betreibt für den Auftraggeber die Zeiterfassungs-
Software ZeitVault als Cloud-Dienst. Gegenstand der Verarbeitung ist die
Erfassung, Bewertung, Auswertung und der Export von Arbeitszeiten der
Beschäftigten des Auftraggebers. Die Dauer entspricht der Laufzeit des
Hauptvertrags `[Vertragsnummer/Datum]`.

## § 2 Art und Zweck der Verarbeitung, Datenarten, Betroffene

- **Zweck:** Arbeitszeiterfassung und -bewertung (ArbZG), Lohnabrechnungs-
  vorbereitung (Exporte), gesetzliche Aufbewahrung (GoBD/AO/MiLoG).
- **Datenarten:** Stammdaten der Beschäftigten (Name, Personalnummer,
  Organisationszuordnung), Zeitstempel-Ereignisse, Abwesenheiten
  (einschließlich der besonderen Kategorie Krankheit, Art. 9 DSGVO),
  Zeitkonten, Lohnarten-Zuordnungen, Audit-Protokolle; optional – nur
  nach dokumentierter Betriebsvereinbarung – Standortdaten (Geofencing,
  standardmäßig deaktiviert).
- **Kategorien betroffener Personen:** Beschäftigte, Auszubildende,
  Leiharbeitnehmer des Auftraggebers; Administratoren des Auftraggebers.

## § 3 Weisungsrecht

Der Auftragnehmer verarbeitet personenbezogene Daten ausschließlich auf
dokumentierte Weisung des Auftraggebers (Art. 28 Abs. 3 lit. a DSGVO).
Weisungsberechtigte und Weisungsempfänger: `[Rollen/Personen]`.

## § 4 Verarbeitungsort

Die Verarbeitung findet ausschließlich in Rechenzentren in
`[Deutschland/EU-Mitgliedstaat]` statt. Eine Übermittlung in Drittländer
findet nicht statt; jede Änderung bedarf der vorherigen Zustimmung des
Auftraggebers und der Garantien der Art. 44 ff. DSGVO.

## § 5 Technische und organisatorische Maßnahmen (TOM)

Der Auftragnehmer trifft die in **Anlage 1** (TOM-Dokumentation,
[`TOM.md`](TOM.md)) beschriebenen Maßnahmen nach Art. 32 DSGVO,
insbesondere Verschlüsselung at rest und in transit, Mandantentrennung
auf Datenbankebene (RLS), rollenbasierte Zugriffe mit MFA-Pflicht für
Administratoren und ein manipulationsevidentes Audit-Protokoll. Die TOM
werden fortgeschrieben; das Schutzniveau darf dabei nicht unterschritten
werden.

## § 6 Unterauftragsverhältnisse

Eingesetzte Unterauftragnehmer sind in **Anlage 2** `[Liste:
Rechenzentrums-/Infrastrukturanbieter, Sitz, Leistung]` aufgeführt. Der
Auftragnehmer informiert über beabsichtigte Änderungen; der Auftraggeber
kann aus wichtigem Grund widersprechen (Art. 28 Abs. 2 DSGVO).

## § 7 Unterstützungspflichten

Der Auftragnehmer unterstützt den Auftraggeber bei Betroffenenrechten
(Art. 12–23 DSGVO; technisch u. a. durch den Datenauszug je
Mitarbeitendem und die Sperr-/Pseudonymisierungsfunktion der
Retention-Engine), bei der Sicherheit der Verarbeitung, bei Meldungen
von Verletzungen (Art. 33, 34 DSGVO; Meldung an den Auftraggeber
unverzüglich, spätestens innerhalb `[24/48]` Stunden ab Kenntnis) und
bei Datenschutz-Folgenabschätzungen (vgl. [`DSFA.md`](DSFA.md)).

## § 8 Löschung und Rückgabe

Nach Vertragsende werden personenbezogene Daten nach Wahl des
Auftraggebers zurückgegeben (Export) und anschließend gelöscht, soweit
keine gesetzlichen Aufbewahrungspflichten (GoBD/AO, MiLoG)
entgegenstehen; insoweit erfolgt Sperrung bis Fristablauf mit
anschließender automatisierter Löschung (Retention-Engine).

## § 9 Nachweise und Kontrollen

Der Auftragnehmer weist die Einhaltung der Pflichten durch geeignete
Nachweise (Auditberichte, Zertifizierungen `[z. B. ISO 27001, soweit
vorhanden]`) nach und ermöglicht Kontrollen des Auftraggebers nach
angemessener Ankündigung.

## § 10 Haftung, Schlussbestimmungen

`[Haftungsregelung, Gerichtsstand, salvatorische Klausel – je
Vertragsgestaltung]`

---

**Anlage 1:** TOM-Dokumentation ([`TOM.md`](TOM.md))
**Anlage 2:** Unterauftragnehmer `[je Kunde zu befüllen]`

*Stand der Vorlage: 2026-12-23. Diese Zusammenfassung rechtlicher
Anforderungen ersetzt keine Rechtsberatung; maßgeblich sind die
offiziellen Quellen und die Prüfung durch die Vertragsparteien.*
