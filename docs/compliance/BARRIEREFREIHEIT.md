# Barrierefreiheit (J-05, BFSG-Kontext)

Die Mitarbeiter-Oberflächen von ZeitVault (Selbstbedienung und
Terminal-/Kiosk-Modus) sollen WCAG 2.1 AA erfüllen. Das
Barrierefreiheitsstärkungsgesetz (BFSG) macht Barrierefreiheit für
bestimmte Produkte/Dienste verbindlich; ob und wie es auf einen
konkreten Einsatz von ZeitVault anwendbar ist, ist je Kunde zu prüfen.

> Hinweis: Diese Zusammenfassung ersetzt keine Rechtsberatung.

## Verfahren

1. **Automatisiertes Audit** (wiederholbar): `apps/web/a11y/audit.mjs`
   prüft die Mitarbeiter-Seiten (`/`, `/heute`, `/zeitkorrektur`,
   `/abwesenheit`, `/konten`, `/hilfe`, `/kiosk`) mit axe-core gegen die
   Regeln `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` – in Light- und
   Dark-Darstellung. Nutzung: API (`AUTH_MODE=dev`) und Web-App starten,
   dann `node a11y/audit.mjs` in `apps/web` (Exit-Code ≠ 0 bei
   Verstößen).
2. **Manuelles Audit** (extern zu beauftragen): Screenreader-Durchlauf,
   vollständige Tastaturbedienung, Fokus-Reihenfolge, Zoom/Reflow,
   verständliche Fehlermeldungen. Der automatisierbare Teil von WCAG
   deckt erfahrungsgemäß nur einen Ausschnitt der AA-Kriterien ab;
   ohne manuelles Audit gibt es keine AA-Konformitätsaussage.

## Stand 2026-12-23

Erstaudit mit Befund **Farbkontrast** (WCAG 1.4.3, „serious") auf allen
sieben Seiten, zwei Ursachen, beide zentral behoben:

- Design-Token `--ink-faint` (schwächste Textfarbe, u. a.
  Sektions-Labels und Hinweise): Light `#8695a5` → `#5d6d80`
  (5,3:1 auf Weiß, 4,7:1 auf dem Seitenhintergrund), Dark `#748899` →
  `#8fa3b5` (6,1:1 auf der Karten-Fläche).
- Kiosk-Aktionsflächen: Weiß auf `teal-500` (2,4:1) → `teal-700`
  (5,4:1), Hover `teal-600`.

Ergebnis nach Behebung: **0 axe-Verstöße** auf allen sieben Seiten in
Light und Dark. Offen bleibt das manuelle AA-Audit (siehe Verfahren,
Punkt 2) sowie die Admin-Oberflächen, die nicht Gegenstand der
Anforderung J-05 sind.
