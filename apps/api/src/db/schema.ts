import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

/** Binärspalte (bytea) für kleine Blobs wie Mitarbeiterfotos. */
const bytea = customType<{ data: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const timeEntrySource = pgEnum('time_entry_source', ['web', 'mobile', 'terminal']);
export const timeEntryStatus = pgEnum('time_entry_status', [
  'open',
  'submitted',
  'approved',
  'corrected',
]);

/** Mandanten. Self-Hosted nutzt genau einen Eintrag mit id = 'default' (ADR-0004). */
export const tenants = pgTable('tenants', {
  id: varchar('id', { length: 64 }).primaryKey(),
  name: varchar('name', { length: 200 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const employeeStatus = pgEnum('employee_status', ['active', 'blocked', 'anonymized']);

export const employees = pgTable(
  'employees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    personnelNumber: varchar('personnel_number', { length: 64 }).notNull(),
    displayName: varchar('display_name', { length: 200 }).notNull(),
    /** B-07: nur fuer die JArbSchG-Automatik (Zweckbindung, Migration 0022). */
    birthDate: date('birth_date'),
    /** B-04: Nachtarbeitnehmer (§ 2 Abs. 5) - kuerzere Ausgleichsperiode. */
    nightWorker: boolean('night_worker').notNull().default(false),
    /**
     * C-06: Grundlohn als GANZZAHLIGE Cent (nie Float, Migration 0025).
     * Optional - ohne Grundlohn nur Zuschlagsminuten, keine Betraege.
     */
    hourlyBaseWageCents: integer('hourly_base_wage_cents'),
    /** E-02: Ein-/Austritt fuer die Urlaubs-Zwoelftelung (Migration 0035). */
    hiredAt: date('hired_at'),
  // I-02: optionale Organisationseinheit (Report-Filter).
  orgUnitId: uuid('org_unit_id'),
  // A-07: zugeordnetes Arbeitszeitmodell (Sollzeiten bzw. Vertrauensarbeitszeit).
  workTimeModelId: uuid('work_time_model_id'),
    // I-03: Default-Kostenstelle fuer nicht projektgebundene Arbeitszeit.
    costCenter: varchar('cost_center', { length: 32 }),
    leftAt: date('left_at'),
    // OIDC-Subject (sub) des verknüpften Nutzers; /me löst darüber den
    // Mitarbeiter des angemeldeten Tokens auf.
    externalId: varchar('external_id', { length: 128 }),
    // J-03: Korrelations-ID des SCIM-Clients (Entra-externalId).
    scimExternalId: varchar('scim_external_id', { length: 128 }),
    // Lebenszyklus für die Retention-/Lösch-Engine (E3, Kern-Invariante 4).
    status: employeeStatus('status').notNull().default('active'),
    blockedAt: timestamp('blocked_at', { withTimezone: true }),
    anonymizedAt: timestamp('anonymized_at', { withTimezone: true }),
    deletionDueDate: date('deletion_due_date'),
    retentionClass: varchar('retention_class', { length: 32 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('employees_tenant_idx').on(t.tenantId),
    uniqueIndex('employees_tenant_personnel_uq').on(t.tenantId, t.personnelNumber),
  ],
);

export type EmployeeRow = typeof employees.$inferSelect;

/**
 * Mitarbeiterfoto (Anzeigebild) für die Terminal-Begrüßung. Ein Bild je
 * Mitarbeitendem, mandantengetrennt (RLS). Es handelt sich um ein einfaches
 * Porträt – KEINE biometrischen Daten (Fingerabdruck bleibt gerätelokal,
 * ADR-0015). Löschung erfolgt mit dem Mitarbeitenden bzw. per Retention
 * (Kern-Invariante 4).
 */
export const employeePhotos = pgTable(
  'employee_photos',
  {
    employeeId: uuid('employee_id').primaryKey(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    contentType: varchar('content_type', { length: 100 }).notNull(),
    data: bytea('data').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('employee_photos_tenant_idx').on(t.tenantId)],
);
export type EmployeePhotoRow = typeof employeePhotos.$inferSelect;

/**
 * Zeiteintraege. Append-only: eine Korrektur erzeugt eine NEUE Revision mit
 * Verweis auf den Vorgaenger (previousEntryId) und Pflicht-Begruendung
 * (correctionReason). UPDATE/DELETE werden auf DB-Ebene per Trigger verhindert
 * (Kern-Invariante 1, GoBD; siehe migrations/0000_init.sql).
 */
// A-01 (ADR-0017): Altbestand/Projektionsziel - kein API-Schreibpfad mehr;
// einzige Ereignisquelle ist stamp_events (Kommentar auf der Tabelle, 0044).
export const timeEntries = pgTable(
  'time_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    endAt: timestamp('end_at', { withTimezone: true }),
    source: timeEntrySource('source').notNull(),
    status: timeEntryStatus('status').notNull().default('open'),
    revision: integer('revision').notNull().default(1),
    previousEntryId: uuid('previous_entry_id'),
    correctionReason: text('correction_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('time_entries_tenant_idx').on(t.tenantId),
    index('time_entries_employee_idx').on(t.employeeId),
  ],
);

export type TimeEntryRow = typeof timeEntries.$inferSelect;
export type NewTimeEntryRow = typeof timeEntries.$inferInsert;

export const stampKind = pgEnum('stamp_kind', [
  'clock_in',
  'break_start',
  'break_end',
  'clock_out',
]);

/** Ergebnis der Standort-Prüfung (Geofencing); Default 'not_required'. */
export const locationCheck = pgEnum('location_check', ['not_required', 'inside', 'outside', 'no_signal']);

/**
 * Rohe Stempelungen (Kommen/Gehen/Pausen) als append-only Ereignisse. Eine
 * Korrektur erzeugt ein NEUES Ereignis; UPDATE/DELETE werden per Trigger
 * verhindert (GoBD). Arbeits-/Pausenzeiten werden daraus berechnet
 * (packages/domain), nicht gespeichert.
 */
export const stampEvents = pgTable(
  'stamp_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    kind: stampKind('kind').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    source: timeEntrySource('source').notNull(),
    // Korrektur: verweist auf das ueberschriebene Ereignis (append-only, B1).
    correctsEventId: uuid('corrects_event_id'),
    correctionReason: text('correction_reason'),
    // Idempotenzschluessel fuer Offline-Sync (B3); NULL bei Server-Erfassung.
    clientEventId: uuid('client_event_id'),
    // Standort-Pruefung (Geofencing, ADR-0014). Beim Insert einmalig gesetzt;
    // Datensparsamkeit: nur Ergebnis/Standort/Distanz, keine rohen Koordinaten.
    locationCheck: locationCheck('location_check').notNull().default('not_required'),
    locationSiteId: uuid('location_site_id'),
    locationDistanceM: integer('location_distance_m'),
    // Einsatzort-Uebersteuerung fuer diesen Stempel (ADR-0016); NULL = der zum
    // Zeitpunkt gueltige Standard-Einsatzort des Mitarbeitenden.
    workLocationId: uuid('work_location_id'),
    // C-09: Bewertungsart der Schicht (am clock_in wirksam, Migration 0027).
    workKind: varchar('work_kind', { length: 16 })
      .$type<'full_work' | 'on_call_duty' | 'standby' | 'travel'>()
      .notNull()
      .default('full_work'),
    // Nacherfassung (A-03): Eintraege > 24 h nach der Arbeitsleistung werden
    // dauerhaft markiert und tragen eine Pflicht-Begruendung.
    lateEntry: boolean('late_entry').notNull().default(false),
    lateReason: text('late_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('stamp_events_tenant_idx').on(t.tenantId),
    index('stamp_events_employee_idx').on(t.employeeId, t.occurredAt),
  ],
);

export type StampEventRow = typeof stampEvents.$inferSelect;
export type NewStampEventRow = typeof stampEvents.$inferInsert;

/**
 * Einsatzorte (ADR-0016): Ort der Arbeitsstaette mit Bundesland, optionalem
 * Gemeindeschluessel (AGS) und IANA-Zeitzone. Die Bewertung (Tagesgrenzen,
 * Feiertage) erfolgt gegen den aufgeloesten Einsatzort (K-01/K-06/C-08).
 */
export const workLocations = pgTable(
  'work_locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    countryCode: varchar('country_code', { length: 2 }).notNull().default('DE'),
    stateCode: varchar('state_code', { length: 8 }),
    municipalityCode: varchar('municipality_code', { length: 16 }),
    /**
     * C-08: Gemeinde-Feiertage als explizite Schluessel (Migration 0026;
     * 'fronleichnam' | 'mariae_himmelfahrt' | 'friedensfest') - keine
     * amtliche Gemeindeliste, Pflege durch die Administration.
     */
    municipalHolidayKeys: jsonb('municipal_holiday_keys')
      .$type<string[]>()
      .notNull()
      .default([]),
    timeZone: varchar('time_zone', { length: 64 }).notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('work_locations_tenant_idx').on(t.tenantId)],
);
export type WorkLocationRow = typeof workLocations.$inferSelect;

// Regelschicht (Schnitt 2; B-08/B-09/B-10): Tarifvertrag/Betriebsvereinbarung
// als referenzierbares Objekt und persistente, versionierte Regelsaetze.
export const collectiveAgreements = pgTable(
  'collective_agreements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    kind: varchar('kind', { length: 32 }).notNull().$type<'collective_agreement' | 'works_agreement'>(),
    name: varchar('name', { length: 200 }).notNull(),
    reference: varchar('reference', { length: 500 }),
    basedOnId: uuid('based_on_id'),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('collective_agreements_tenant_idx').on(t.tenantId)],
);
export type CollectiveAgreementRow = typeof collectiveAgreements.$inferSelect;

// Mitarbeitergruppen (B-11): Regelsaetze koennen je Gruppe gelten
// ("pro Mitarbeitergruppe umschaltbar").
export const employeeGroups = pgTable(
  'employee_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('employee_groups_tenant_idx').on(t.tenantId)],
);
export type EmployeeGroupRow = typeof employeeGroups.$inferSelect;

export const employeeGroupMembers = pgTable(
  'employee_group_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    groupId: uuid('group_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('employee_group_members_tenant_idx').on(t.tenantId, t.employeeId, t.validFrom)],
);
export type EmployeeGroupMemberRow = typeof employeeGroupMembers.$inferSelect;

export const ruleSets = pgTable(
  'rule_sets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    layer: varchar('layer', { length: 32 })
      .notNull()
      .$type<'collective_agreement' | 'works_agreement' | 'individual'>(),
    collectiveAgreementId: uuid('collective_agreement_id'),
    employeeId: uuid('employee_id'),
    /** Gruppen-Scope (B-11): Regelsatz gilt nur fuer Mitglieder der Gruppe. */
    employeeGroupId: uuid('employee_group_id'),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    params: jsonb('params').notNull().$type<Record<string, number | string | boolean>>(),
    active: boolean('active').notNull().default(true),
    /** ADR-0022: Deaktivierungszeitpunkt - Basis der Regelstand-Kappung. */
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('rule_sets_tenant_idx').on(t.tenantId, t.validFrom)],
);
export type RuleSetRow = typeof ruleSets.$inferSelect;

export const reprocessingRuns = pgTable(
  'reprocessing_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    triggerKind: varchar('trigger_kind', { length: 32 })
      .notNull()
      .$type<'rule_set_change' | 'manual'>(),
    ruleSetId: uuid('rule_set_id'),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    status: varchar('status', { length: 16 }).notNull().$type<'completed' | 'failed'>(),
    summary: jsonb('summary').notNull().$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('reprocessing_runs_tenant_idx').on(t.tenantId, t.createdAt)],
);
export type ReprocessingRunRow = typeof reprocessingRuns.$inferSelect;

// ADR-0021: Durable Audit-Outbox (Versandwarteschlange zum Ledger; der
// manipulationsevidente Trail entsteht weiterhin NUR im Ledger-Service).
export const auditOutbox = pgTable(
  'audit_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    /** Strikte Versandreihenfolge (Migration 0032: IDENTITY). */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    event: jsonb('event').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
  },
  (t) => [index('audit_outbox_tenant_idx').on(t.tenantId)],
);
export type AuditOutboxRow = typeof auditOutbox.$inferSelect;

// F-03 (ADR-0020): Abrechnungsperiode mit Freigabekette; eingefrorene
// Perioden sind unveraenderlich (DB-Trigger, Migration 0029).
export const payrollPeriods = pgTable(
  'payroll_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    /** Kalendermonat 'YYYY-MM'. */
    period: varchar('period', { length: 7 }).notNull(),
    status: varchar('status', { length: 32 })
      .$type<'open' | 'employee_approved' | 'manager_approved' | 'frozen'>()
      .notNull()
      .default('open'),
    employeeApprovedAt: timestamp('employee_approved_at', { withTimezone: true }),
    employeeApprovedBy: varchar('employee_approved_by', { length: 128 }),
    managerApprovedAt: timestamp('manager_approved_at', { withTimezone: true }),
    managerApprovedBy: varchar('manager_approved_by', { length: 128 }),
    frozenAt: timestamp('frozen_at', { withTimezone: true }),
    frozenBy: varchar('frozen_by', { length: 128 }),
    /** E-09: dokumentierte Entscheidung bei Freeze trotz offener Antraege. */
    openItemsDecision: text('open_items_decision'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('payroll_periods_tenant_idx').on(t.tenantId, t.period),
    uniqueIndex('payroll_periods_tenant_period_uq').on(t.tenantId, t.period),
  ],
);
export type PayrollPeriodRow = typeof payrollPeriods.$inferSelect;

// C-11: Persistiertes Lohnartenmapping (Kategorie -> Abrechnungsschluessel;
// Aenderung ohne Deployment wirksam). Keine DATEV-Feldlayouts (CLAUDE.md 9).
export const payrollMappings = pgTable(
  'payroll_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    category: varchar('category', { length: 32 }).notNull(),
    lohnart: varchar('lohnart', { length: 32 }).notNull(),
    kostenstelle: varchar('kostenstelle', { length: 32 }),
    ausfallschluessel: varchar('ausfallschluessel', { length: 32 }),
    /** Verguetungsfaktor in Prozent je Bewertungsart (C-09); NULL = 100. */
    factorPercent: integer('factor_percent'),
    /** F-04: Differenz-Lohnart fuer Retro-Zeilen (Migration 0031). */
    retroLohnart: varchar('retro_lohnart', { length: 32 }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('payroll_mappings_tenant_idx').on(t.tenantId),
    uniqueIndex('payroll_mappings_tenant_category_uq').on(t.tenantId, t.category),
  ],
);
export type PayrollMappingRow = typeof payrollMappings.$inferSelect;

// B-13: Verstosswarnungen fuer die Fuehrungskraft (praeventiv beim Erfassen).
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    audience: varchar('audience', { length: 32 }).notNull().default('manager'),
    employeeId: uuid('employee_id').notNull(),
    code: varchar('code', { length: 64 }).notNull(),
    severity: varchar('severity', { length: 16 }).notNull(),
    message: text('message').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp('read_at', { withTimezone: true }),
    // E-09: fachlicher Bezug (z. B. Antrags-ID) fuer deduplizierte Eskalationen.
    subjectId: varchar('subject_id', { length: 128 }),
  },
  (t) => [index('notifications_tenant_idx').on(t.tenantId, t.createdAt)],
);
export type NotificationRow = typeof notifications.$inferSelect;

/** Standard-Einsatzort je Mitarbeitendem mit Gueltigkeitshistorie (ADR-0016). */
export const employeeWorkLocations = pgTable(
  'employee_work_locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    workLocationId: uuid('work_location_id').notNull(),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('employee_work_locations_tenant_idx').on(t.tenantId),
    index('employee_work_locations_employee_idx').on(t.tenantId, t.employeeId, t.validFrom),
  ],
);
export type EmployeeWorkLocationRow = typeof employeeWorkLocations.$inferSelect;

/** Mandanteneinstellung Geofencing (Default AUS, Kern-Invariante 5). */
export const geofenceSettings = pgTable('geofence_settings', {
  tenantId: varchar('tenant_id', { length: 64 }).primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  updatedBy: varchar('updated_by', { length: 128 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export type GeofenceSettingsRow = typeof geofenceSettings.$inferSelect;

/** Standorte/Geofences eines Mandanten (Mittelpunkt + Radius in Metern). */
export const geofenceSites = pgTable(
  'geofence_sites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    radiusM: integer('radius_m').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('geofence_sites_tenant_idx').on(t.tenantId)],
);
export type GeofenceSiteRow = typeof geofenceSites.$inferSelect;

/**
 * Zeiterfassungs-Terminal. Authentifiziert sich mit einem Geräte-Token; nur der
 * Hash wird gespeichert. Keine biometrischen Daten am Server (ADR-0015).
 */
export const terminals = pgTable(
  'terminals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    tokenHash: varchar('token_hash', { length: 128 }).notNull(),
    active: boolean('active').notNull().default(true),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('terminals_tenant_idx').on(t.tenantId), index('terminals_token_idx').on(t.tenantId, t.tokenHash)],
);
export type TerminalRow = typeof terminals.$inferSelect;

/** NFC-Chip -> Mitarbeitender (UID je Mandant eindeutig). */
export const nfcCredentials = pgTable(
  'nfc_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    uid: varchar('uid', { length: 128 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('nfc_credentials_tenant_uid_uq').on(t.tenantId, t.uid),
    index('nfc_credentials_tenant_idx').on(t.tenantId),
  ],
);
export type NfcCredentialRow = typeof nfcCredentials.$inferSelect;

/** Admin-Kennzeichnung eines Stempels („blinken"); getrennte Workflow-Entität. */
export const stampFlags = pgTable(
  'stamp_flags',
  {
    eventId: uuid('event_id').primaryKey(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    flagged: boolean('flagged').notNull().default(true),
    reason: text('reason'),
    flaggedBy: varchar('flagged_by', { length: 128 }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('stamp_flags_tenant_idx').on(t.tenantId)],
);
export type StampFlagRow = typeof stampFlags.$inferSelect;

export const absenceType = pgEnum('absence_type', [
  'vacation',
  'sick',
  'special',
  // E-07 (Migration 0034): eigene Arten mit konfigurierbaren Flags.
  'maternity_protection',
  'parental_leave',
  'care_leave',
  'employment_ban',
]);

// E-01/E-02: Wochenverteilung + vertragliche Urlaubsbasis mit Gueltigkeit.
export const employeeVacationProfiles = pgTable(
  'employee_vacation_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    workdaysPerWeek: integer('workdays_per_week').notNull(),
    baseWerktage: integer('base_werktage').notNull().default(24),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('employee_vacation_profiles_tenant_idx').on(t.tenantId, t.employeeId, t.validFrom)],
);
export type EmployeeVacationProfileRow = typeof employeeVacationProfiles.$inferSelect;

// E-04: revisionssicherer Versandnachweis der Hinweispflicht (append-only).
export const vacationNotices = pgTable(
  'vacation_notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    year: integer('year').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
    recipient: varchar('recipient', { length: 300 }).notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('vacation_notices_tenant_idx').on(t.tenantId, t.employeeId, t.year)],
);
export type VacationNoticeRow = typeof vacationNotices.$inferSelect;

// E-03: Uebertragsstichtag je Mandant (Default 31.03.).
export const vacationSettings = pgTable(
  'vacation_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    carryoverDeadline: varchar('carryover_deadline', { length: 5 }).notNull().default('03-31'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('vacation_settings_tenant_uq').on(t.tenantId)],
);
export type VacationSettingsRow = typeof vacationSettings.$inferSelect;

// E-09: Genehmiger-Vertretung (zeitlich begrenzt, widerrufbar, auditiert).
export const approverDelegations = pgTable('approver_delegations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: varchar('tenant_id', { length: 64 }).notNull(),
  approverId: uuid('approver_id').notNull(),
  delegateId: uuid('delegate_id').notNull(),
  validFrom: date('valid_from').notNull(),
  validTo: date('valid_to').notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export type ApproverDelegationRow = typeof approverDelegations.$inferSelect;

// I-02: Organisationseinheiten (Report-Filter).
export const orgUnits = pgTable(
  'org_units',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('org_units_tenant_name_uq').on(t.tenantId, t.name)],
);
export type OrgUnitRow = typeof orgUnits.$inferSelect;

/**
 * J-03: mandantengebundene SCIM-Bearer-Tokens (nur Hash). Der Mandant steht
 * im Token (`zvs1.<tenant>.<secret>`), damit der Auth-Lookup unter aktiver
 * RLS laeuft (set_config vor dem Select, Kern-Invariante 3).
 */
export const scimTokens = pgTable(
  'scim_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    label: varchar('label', { length: 200 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('scim_tokens_tenant_idx').on(t.tenantId)],
);
export type ScimTokenRow = typeof scimTokens.$inferSelect;

// H-01: Auswertungsverbot je Mandant (BetrVG Paragraf 87 Abs. 1 Nr. 6).
export const analyticsSettings = pgTable(
  'analytics_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    individualEvaluation: boolean('individual_evaluation').notNull().default(true),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('analytics_settings_tenant_uq').on(t.tenantId)],
);
export type AnalyticsSettingsRow = typeof analyticsSettings.$inferSelect;

// E-07: Flags je Abwesenheitsart (Defaults: domain type-policy.ts).
export const absenceTypeConfigs = pgTable(
  'absence_type_configs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    type: absenceType('type').notNull(),
    reducesVacation: boolean('reduces_vacation').notNull(),
    paid: boolean('paid').notNull(),
    svRelevant: boolean('sv_relevant').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('absence_type_configs_tenant_idx').on(t.tenantId),
    uniqueIndex('absence_type_configs_tenant_type_uq').on(t.tenantId, t.type),
  ],
);
export type AbsenceTypeConfigRow = typeof absenceTypeConfigs.$inferSelect;
export const absenceStatus = pgEnum('absence_status', [
  'requested',
  'approved',
  'rejected',
  'cancelled',
]);

/**
 * Abwesenheitsantraege (Urlaub/Krankheit/Sonderurlaub) mit Genehmigungs-Workflow
 * (C1). Anders als TimeEntry/StampEvent ist dies eine Workflow-Entitaet mit
 * Statuswechseln (requested -> approved/rejected/cancelled); jeder Schritt erzeugt
 * ein AuditEvent (Kern-Invariante 2). Mandantentrennung via RLS (ADR-0004).
 */
export const absenceRequests = pgTable(
  'absence_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    type: absenceType('type').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    status: absenceStatus('status').notNull().default('requested'),
    /** E-05: AU-Nachweis liegt vor (Voraussetzung der Nachgewaehrung). */
    certificate: boolean('certificate').notNull().default(false),
    reason: text('reason'),
    approverId: varchar('approver_id', { length: 128 }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('absence_requests_tenant_idx').on(t.tenantId),
    index('absence_requests_employee_idx').on(t.employeeId),
  ],
);

export type AbsenceRequestRow = typeof absenceRequests.$inferSelect;
export type NewAbsenceRequestRow = typeof absenceRequests.$inferInsert;

/** Projekte (Stammdaten, veränderbar) für die Projektzeiterfassung (F2). */
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    code: varchar('code', { length: 32 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    // I-03: Kostenstelle/Kostentraeger des Projekts fuer die Zuordnung
    // der darauf gebuchten Arbeitszeit im Lohnexport.
    costCenter: varchar('cost_center', { length: 32 }),
    costObject: varchar('cost_object', { length: 32 }),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('projects_tenant_idx').on(t.tenantId),
    uniqueIndex('projects_tenant_code_uq').on(t.tenantId, t.code),
  ],
);
export type ProjectRow = typeof projects.$inferSelect;

/**
 * Projektzeit-Buchungen (lohn-/abrechnungsrelevant, append-only). Korrektur über
 * vorzeichenbehaftete Gegenbuchung; UPDATE/DELETE per Trigger verhindert
 * (Kern-Invariante 1; siehe migrations/0011_projects.sql).
 */
export const projectTimeEntries = pgTable(
  'project_time_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    projectId: uuid('project_id').notNull(),
    workDate: date('work_date').notNull(),
    minutes: integer('minutes').notNull(),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('project_time_tenant_idx').on(t.tenantId),
    index('project_time_project_idx').on(t.projectId, t.workDate),
    index('project_time_employee_idx').on(t.employeeId, t.workDate),
  ],
);
export type ProjectTimeEntryRow = typeof projectTimeEntries.$inferSelect;

export const eauStatus = pgEnum('eau_status', ['requested', 'submitted', 'confirmed', 'failed']);

/**
 * eAU-Abrufe (F1, Gerüst). Workflow-Entität mit Statuswechseln (veränderbar).
 * Datensparsam: KEIN Diagnoseinhalt, nur Status/Referenz (Art. 9 DSGVO). Die
 * Übertragung erfolgt über ein zertifiziertes externes Gateway (blockiert).
 */
export const eauRequests = pgTable(
  'eau_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    status: eauStatus('status').notNull().default('requested'),
    externalRef: varchar('external_ref', { length: 128 }),
    lastError: text('last_error'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('eau_requests_tenant_idx').on(t.tenantId),
    index('eau_requests_employee_idx').on(t.employeeId),
  ],
);
export type EauRequestRow = typeof eauRequests.$inferSelect;

export const exportKind = pgEnum('export_kind', ['gobd_time', 'payroll_generic', 'accrual_basis', 'kug_evidence']);

/**
 * Protokoll der GoBD-Prüfexporte (D2). Jeder Lauf ist ein unveränderlicher
 * Eintrag mit Prüfsumme (reproduzierbar); UPDATE/DELETE werden per Trigger
 * verhindert (Kern-Invariante 1; siehe migrations/0008_export_jobs.sql).
 */
export const exportJobs = pgTable(
  'export_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    kind: exportKind('kind').notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    format: varchar('format', { length: 16 }).notNull(),
    rowCount: integer('row_count').notNull(),
    checksum: varchar('checksum', { length: 64 }).notNull(),
    requestedBy: varchar('requested_by', { length: 128 }).notNull(),
    /** F-05: aufbewahrter Exportinhalt (Byte-Anker; NULL nur bei Alt-Jobs). */
    content: text('content'),
    /** F-05/ADR-0020: created_at-Kappung des Laufs (frozen_at) oder NULL (Live-Stand). */
    dataCutoff: timestamp('data_cutoff', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('export_jobs_tenant_idx').on(t.tenantId, t.createdAt)],
);

export type ExportJobRow = typeof exportJobs.$inferSelect;

export const accountKind = pgEnum('account_kind', ['overtime', 'flextime', 'vacation', 'annual_working_time']);

/**
 * Buchungen der Arbeitszeitkonten (C2). Append-only/lohnrelevant: eine Korrektur
 * erfolgt ueber eine vorzeichenbehaftete Gegenbuchung, UPDATE/DELETE werden per
 * Trigger verhindert (Kern-Invariante 1; siehe migrations/0007_accounts.sql).
 * Einheit je Kontoart: Minuten (overtime/flextime), Tage (vacation).
 */
export const accountTransactions = pgTable(
  'account_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    account: accountKind('account').notNull(),
    amount: integer('amount').notNull(),
    effectiveDate: date('effective_date').notNull(),
    reason: text('reason'),
    sourceType: varchar('source_type', { length: 64 }),
    sourceId: varchar('source_id', { length: 128 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('account_transactions_tenant_idx').on(t.tenantId),
    index('account_transactions_employee_idx').on(t.employeeId, t.account, t.effectiveDate),
  ],
);

export type AccountTransactionRow = typeof accountTransactions.$inferSelect;
export type NewAccountTransactionRow = typeof accountTransactions.$inferInsert;

export const correctionKind = pgEnum('correction_kind', ['add', 'correct']);
export const correctionStatus = pgEnum('correction_status', ['requested', 'approved', 'rejected']);

/**
 * Anpassungsanträge ("Stempel vergessen"): Mitarbeitende beantragen das
 * Nachtragen/Korrigieren einer Stempelung. Workflow-Entität (Statuswechsel).
 * Erst die Freigabe erzeugt den append-only Stempel (siehe migrations/0014).
 */
export const stampCorrectionRequests = pgTable(
  'stamp_correction_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    employeeId: uuid('employee_id').notNull(),
    kind: correctionKind('kind').notNull(),
    targetEventId: uuid('target_event_id'),
    proposedKind: stampKind('proposed_kind').notNull(),
    proposedOccurredAt: timestamp('proposed_occurred_at', { withTimezone: true }).notNull(),
    reason: text('reason').notNull(),
    status: correctionStatus('status').notNull().default('requested'),
    approverId: varchar('approver_id', { length: 128 }),
    appliedEventId: uuid('applied_event_id'),
    note: text('note'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('correction_requests_tenant_idx').on(t.tenantId),
    index('correction_requests_employee_idx').on(t.employeeId),
  ],
);
export type StampCorrectionRequestRow = typeof stampCorrectionRequests.$inferSelect;

/**
 * Lizenz je Mandant (Sitzplatz-Modell). Speichert das signierte Token und die
 * daraus verifizierten Felder; genau eine aktive Lizenz je Mandant (siehe
 * migrations/0015). Der oeffentliche Schluessel zur Pruefung ist konfiguriert.
 */
export const licenses = pgTable('licenses', {
  tenantId: varchar('tenant_id', { length: 64 }).primaryKey(),
  licenseId: uuid('license_id').notNull(),
  customer: varchar('customer', { length: 200 }).notNull(),
  tier: varchar('tier', { length: 64 }).notNull(),
  seats: integer('seats').notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  validUntil: timestamp('valid_until', { withTimezone: true }).notNull(),
  features: jsonb('features').notNull().default([]),
  token: text('token').notNull(),
  activatedBy: varchar('activated_by', { length: 128 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export type LicenseRow = typeof licenses.$inferSelect;

/** Versionierte Arbeitszeitmodelle (Sollzeit je Wochentag in Minuten). */
export const workTimeModels = pgTable(
  'work_time_models',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    targetMinutes: integer('target_minutes').array().notNull(),
    // A-07: Vertrauensarbeitszeit - keine Sollzeit-Pruefung, ArbZG laeuft.
    trustBased: boolean('trust_based').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('work_time_models_tenant_idx').on(t.tenantId)],
);

export type WorkTimeModelRow = typeof workTimeModels.$inferSelect;
