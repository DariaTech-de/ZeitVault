# Technische und organisatorische Maßnahmen (TOM) nach Art. 32 DSGVO

Dieses Dokument beschreibt die technischen und organisatorischen
Maßnahmen von ZeitVault. Es dient als **Anlage 1 der AVV-Vorlage**
([`AVV-VORLAGE.md`](AVV-VORLAGE.md)) im Cloud-Betrieb und als
Betriebsvorgabe im Self-Hosted-Betrieb. Querverweise:
[`DSGVO.md`](DSGVO.md), [`DSFA.md`](DSFA.md),
[`VVT-ROPA.md`](VVT-ROPA.md), [`../../SECURITY.md`](../../SECURITY.md).

> Hinweis: Diese Zusammenfassung ersetzt keine Rechtsberatung.

## 1. Vertraulichkeit

### 1.1 Zutritts-/Zugangskontrolle
- Cloud: Rechenzentren in DE/EU mit Zutrittskontrolle des Providers
  (Anlage 2 der AVV); kein physischer Zugriff durch DariaTech-Personal.
- Authentifizierung über Keycloak (OIDC/SAML), **MFA-Pflicht für
  Administratoren**, optional Passkeys/WebAuthn (ADR-0012).

### 1.2 Zugriffskontrolle (Least Privilege)
- RBAC + ABAC (Standort/Abteilung); Berechtigungsmatrix testgesichert
  (`apps/api/src/auth/permission-matrix.test.ts`, H-02).
- Der Anwendungs-DB-User darf Audit-Events nur einfügen, nie ändern oder
  löschen (eingeschränkte Grants, append-only-Trigger).
- Jeder lesende Zugriff auf personenbezogene Daten wird protokolliert.

### 1.3 Mandantentrennung
- `tenant_id` in jeder Tabelle; **Row-Level Security mit FORCE** auf
  Datenbankebene erzwungen (ADR-0004) – Isolation auch bei App-Fehlern.

### 1.4 Verschlüsselung at rest (verbindliche Betriebsvorgabe)
- **Cloud:** ausschließlich verschlüsselte Volumes/Blockspeicher des
  EU-Providers (AES-256) für PostgreSQL, Valkey-Persistenz und
  Objektspeicher (S3-SSE für die WORM-Ledger-Ablage); Schlüsselverwaltung
  im Provider-KMS, Envelope-Encryption gemäß `DSGVO.md` Paragraf 11.
- **Self-Host:** Der Betrieb auf unverschlüsselten Datenträgern ist
  **nicht zulässig**. Vorgabe: Full-Disk-/Volume-Verschlüsselung
  (z. B. LUKS/dm-crypt unter Linux) für alle Pfade mit Datenbank-,
  Objektspeicher- und Backup-Daten; die Inbetriebnahme-Checkliste in
  [`../../infra/docker/README.md`](../../infra/docker/README.md)
  verlangt dies vor Produktivsetzung. PostgreSQL bietet keine
  eingebaute Datei-Verschlüsselung (keine TDE) – die Volume-Ebene ist
  daher der verbindliche Mechanismus.
- **Backups:** nur verschlüsselt (Repository-Verschlüsselung des
  Backup-Werkzeugs oder verschlüsseltes Ziel-Volume); Schlüssel getrennt
  von den Backups aufbewahren (OpenBao bzw. SOPS, nie im Repo).
- **Feldverschlüsselung:** besonders sensible Felder zusätzlich
  anwendungsseitig verschlüsselt (`DSGVO.md` Paragraf 12).

### 1.5 Verschlüsselung in transit
- TLS 1.3 an allen Außenkanten (Caddy/Ingress); interne Dienst-zu-Dienst-
  Verbindungen TLS bzw. in getrennten Netzsegmenten.

## 2. Integrität

- Append-only-`TimeEntry`/`stamp_events` (Korrektur nur als neuer
  Datensatz mit Grund, Kern-Invariante 1).
- Getrennter, hash-verketteter Audit-Ledger (`prev_hash`-Kette,
  ADR-0006, ADR-0021) – Manipulation ist evident.
- Signierte Container-Images/Releases (Cosign), SBOM je Release.

## 3. Verfügbarkeit und Belastbarkeit

- Tägliche automatisierte Backups mit dokumentiertem
  Wiederherstellungstest (Runbooks in `infra/`).
- Health-Checks, Observability (OpenTelemetry/Prometheus) ohne
  unnötige Personenbezüge in Logs (Datensparsamkeit).

## 4. Verfahren zur regelmäßigen Überprüfung

- CI-Gate: Lint → Tests (inkl. RLS- und Invarianten-Tests) →
  Security-Scans (SAST, Dependency-/Container-Scanning) → SBOM →
  signierter Build; rote CI blockiert Merges.
- EOL-Check verhindert End-of-Life-Abhängigkeiten; Versionsstrategie
  nach ADR-0003.
- Datenschutz-Folgenabschätzung: [`DSFA.md`](DSFA.md);
  Verarbeitungsverzeichnis: [`VVT-ROPA.md`](VVT-ROPA.md).

## 5. Datensparsamkeit und Betroffenenrechte

- GPS/Geofencing standardmäßig deaktiviert; Aktivierung nur nach
  Betriebsvereinbarung (Kern-Invariante 5, ADR-0014).
- Auswertungsschutz: individuelle Auswertungen abschaltbar,
  k-Anonymität (k ≥ 5) in Dashboards (H-01).
- Datenauszug je Mitarbeitendem (Art. 15/20; `gdprExport`, H-04);
  Sperrung/Pseudonymisierung statt Hartlöschung bis Fristablauf
  (Retention-Engine, Kern-Invariante 4).

*Stand: 2026-12-23.*
