# API-Versionierung und Deprecation-Politik (J-04)

Die externe REST-API von ZeitVault ist offen dokumentiert (OpenAPI 3.1,
generiert unter `/api/docs`) und **URI-versioniert**.

## Regeln

1. **Kanonische Pfade** liegen unter `/api/v1/...`. Neue Clients verwenden
   ausschließlich versionierte Pfade.
2. **Kompatibilitäts-Alias:** Aufrufe ohne Versionssegment (`/api/...`)
   werden übergangsweise identisch zu `v1` bedient. Dieser Alias ist
   abgekündigt, sobald `v2` eingeführt wird, und entfällt mit dem Ende des
   `v1`-Supports.
3. **Nicht brechende Änderungen** (neue Endpunkte, neue optionale Felder,
   zusätzliche Enum-Werte in Antworten) erscheinen innerhalb von `v1`.
   Clients müssen unbekannte Antwortfelder tolerieren.
4. **Brechende Änderungen** (Feld entfernen/umbenennen, Semantik ändern,
   Pflichtparameter ergänzen) erscheinen ausschließlich als neue
   Major-Version (`/api/v2/...`). Die Vorgängerversion wird ab
   Ankündigung **mindestens 12 Monate** parallel betrieben.
5. **Ankündigung:** Deprecations werden im Release-Changelog und in der
   OpenAPI-Beschreibung der betroffenen Endpunkte vermerkt.
6. **Versionsquelle:** Die in OpenAPI ausgewiesene Version stammt aus der
   `version` in `apps/api/package.json` (eine Quelle der Wahrheit).

## Technische Umsetzung

NestJS-URI-Versionierung mit `defaultVersion: [VERSION_NEUTRAL, '1']`
(`apps/api/src/main.ts`): alle Controller beantworten `/api/v1/...` und —
als Alias nach Regel 2 — `/api/...`. Endpunkte einer künftigen `v2`
markieren abweichende Controller/Handler mit `@Version('2')`.
