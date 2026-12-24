# SCIM-Provisioning (J-03)

ZeitVault stellt einen SCIM-2.0-Endpunkt (RFC 7643/7644) bereit, über den
ein Identity-Provider (Microsoft Entra ID / Active Directory, oder jedes
andere SCIM-fähige IdM) Mitarbeitende automatisch anlegt, aktualisiert und
deprovisioniert.

## Endpunkt und Authentifizierung

- Basis-URL: `https://<host>/api/scim/v2` (der unversionierte Alias; die
  SCIM-Schnittstelle trägt ihre eigene Version im Pfad).
- Authentifizierung: Bearer-Token (`Authorization: Bearer zvs1.<tenant>.<secret>`).
  Das Token ist **mandantengebunden** und wird ausschließlich als
  SHA-256-Hash gespeichert; der Mandant steht im Token selbst, damit der
  Auth-Lookup unter aktiver Row-Level Security läuft (Kern-Invariante 3).
- Token-Verwaltung (nur `admin`, jede Aktion auditiert, Kern-Invariante 2):
  - `POST /api/v1/admin/scim-tokens` `{ "label": "Entra ID Produktion" }`
    → `{ id, token }`. Der Klartext wird genau **einmal** zurückgegeben.
  - `GET /api/v1/admin/scim-tokens` → Liste (ohne Hash/Klartext).
  - `POST /api/v1/admin/scim-tokens/:id/revoke` → Widerruf (sofort wirksam).
- Tokens haben kein automatisches Ablaufdatum; Rotation ist organisatorisch
  festzulegen (empfohlen: jährlich, sowie bei Personalwechsel im IdM-Betrieb).

## Unterstützte Operationen

| Operation | Verhalten |
|---|---|
| `GET /ServiceProviderConfig` | Fähigkeiten (PATCH ja, Filter ja, Bulk nein) |
| `GET /Users?filter=userName eq "..."` | Korrelation (einziger unterstützter Filter) |
| `GET /Users/:id`, `GET /Users` | Lesen (Pagination über `startIndex`/`count`) |
| `POST /Users` | Mitarbeitenden anlegen |
| `PATCH /Users/:id` | Attribute ersetzen (`replace`/`add`, auch path-los) |
| `DELETE /Users/:id` | **Nur Deaktivierung** — kein Hard-Delete |

Gruppen (`/Groups`) werden nicht provisioniert; Rollen werden über das
OIDC-Token (Keycloak) vergeben, nicht über SCIM.

## Attribut-Mapping

| SCIM-Attribut | ZeitVault-Feld | Hinweis |
|---|---|---|
| `userName` | `employees.external_id` | Login-Verknüpfung: `/me` löst den angemeldeten Nutzer über dieses Feld auf. Das IdM muss dasselbe Subject im OIDC-Token liefern (siehe unten). |
| `displayName` (bzw. `userName` als Fallback) | `employees.display_name` | |
| `urn:...:enterprise:2.0:User → employeeNumber` | `employees.personnel_number` | **Pflicht** beim Anlegen: die Personalnummer ist der stabile Anker für Lohnexport und Prüfungen. Ohne sie wird mit 400 abgewiesen. |
| `externalId` | `employees.scim_external_id` | Korrelations-ID des IdM (z. B. Entra-Objekt-ID). |
| `active` | `employees.left_at` | `false` setzt das Austrittsdatum auf heute (falls leer); `true` setzt es zurück. |

## Deprovisionierung (Kern-Invariante 4)

`active=false` und `DELETE` setzen ausschließlich `left_at`. Es wird
**niemals** hart gelöscht: Zeiterfassungs- und Lohndaten unterliegen
Aufbewahrungspflichten; die Retention-Engine sperrt/pseudonymisiert und
löscht erst nach Fristablauf. Jede Änderung schreibt ein `employee.update`-
Audit-Event mit alt→neu-Diff und `source: "scim"` (Akteur `scim-client`).

## Einrichtung in Entra ID (Kurzfassung)

1. In ZeitVault als Administrator ein SCIM-Token erzeugen (siehe oben).
2. Entra ID → Enterprise-Anwendung → Provisioning → Modus „Automatisch";
   Mandanten-URL `https://<host>/api/scim/v2`, geheimer Token = das Token.
3. Attribut-Mapping prüfen: `employeeNumber` muss gefüllt sein (sonst 400);
   `userName` auf das Attribut mappen, das auch im OIDC-Login als Subject
   ankommt (in der Regel der UPN).
4. „Verbindung testen" — Entra prüft `ServiceProviderConfig` und den Filter.

Hinweis: Die Übereinstimmung von SCIM-`userName` und OIDC-Subject ist eine
Konfigurationsentscheidung des IdM-Verbunds (Keycloak-Federation); siehe
`docs/findings.md`.
