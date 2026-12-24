import { Inject, Injectable } from '@nestjs/common';
import { type SQL, and, asc, eq, gte, lt, sql } from 'drizzle-orm';
import {
  type AccountBalance,
  type Finding,
  type OvertimeWeekSummary,
  type StampEvent,
  averagingWindow,
  buildAccountingDays,
  computeBalances,
  evaluateRestCompensation,
  evaluateSundayHolidayRest,
  evaluateWeeklyWorkTime,
  evaluateWorkingTimeAverage,
  foldShifts,
  isHolidayAtLocation,
  restPeriodsFromShifts,
  shiftAccountingDay,
  shiftResolution,
  summarizeOvertime,
  trimLeadingWindowCut,
} from '@zeitvault/domain';
import type { Bundesland } from '@zeitvault/domain';
import { TenantContextService } from '../common/tenant-context.service';
import {
  type AccountTransactionRow,
  type StampEventRow,
  accountTransactions,
  employees,
  orgUnits,
  stampEvents,
  workTimeModels,
  type WorkTimeModelRow,
} from '../db/schema';
import { DB, type Database } from '../db/tokens';
import { type RulePackageResolver, RuleResolutionService } from '../rules/rule-resolution.service';
import { closeOverCorrections, stampCorrectorFetcher } from '../stamping/event-window';
import { WorkLocationService } from '../work-location/work-location.service';
import { K_ANONYMITY } from '../admin/analytics-settings.service';

function toStampEvent(row: StampEventRow): StampEvent {
  return {
    id: row.id,
    kind: row.kind,
    at: row.occurredAt,
    workKind: row.workKind,
    correctsId: row.correctsEventId,
    // Korrekturweg-Herkunft (auch Nachtraege ohne correctsId): unterscheidet
    // 'closed' von 'closed_by_correction' (ADR-0019).
    viaCorrection: row.correctsEventId !== null || row.correctionReason !== null,
  };
}

/**
 * Kontext-Erweiterung des Ladefensters (ADR-0018): Schichten, die vor `from`
 * beginnen und in den Zeitraum hineinragen (bzw. am `to`-Tag beginnen und
 * danach enden), muessen vollstaendig geladen werden. 48 h decken jede Schicht
 * samt Zeitzonen-Versatz ab.
 */
const RANGE_PAD_MS = 48 * 60 * 60 * 1000;

/** Ladefenster [from, to] (lokale Kalendertage) mit Kontext-Vor-/Nachlauf. */
function rangeWhere(column: typeof stampEvents.occurredAt, from: string, to: string): SQL {
  const start = new Date(new Date(`${from}T00:00:00.000Z`).getTime() - RANGE_PAD_MS);
  const endExclusive = new Date(
    new Date(`${to}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000 + RANGE_PAD_MS,
  );
  return and(gte(column, start), lt(column, endExclusive)) as SQL;
}

export interface TimesheetDay {
  date: string;
  workedMinutes: number;
  breakMinutes: number;
  /**
   * A-07: Sollminuten laut Arbeitszeitmodell (null ohne Modell und bei
   * Vertrauensarbeitszeit - dort findet KEINE Sollzeit-Pruefung statt).
   */
  targetMinutes: number | null;
  deviationMinutes: number | null;
  findings: Finding[];
}

export interface Timesheet {
  employeeId: string;
  from: string;
  to: string;
  days: TimesheetDay[];
  totalWorkedMinutes: number;
  totalBreakMinutes: number;
  /**
   * C-10: zwei GETRENNTE Wochenzaehler - Ueberstunden (ueber das
   * Vertragsmass, tariflich konfigurierbar) vs. Mehrarbeit (ueber die
   * Hoechstarbeitszeit); davon haengt die Zuschlagspflicht ab.
   */
  overtimeWeeks: OvertimeWeekSummary[];
}

export interface ViolationEntry {
  employeeId: string;
  displayName: string;
  date: string;
  findings: Finding[];
}

/**
 * H-03: aggregierte Verstosszeile fuer den Betriebsrat - OHNE
 * Einzelleistungsdaten (keine Mitarbeiter-IDs, Namen oder Einzeltage).
 * orgUnitId null = Gesamtzeile des Mandanten.
 */
export interface ViolationSummaryRow {
  orgUnitId: string | null;
  orgUnitName: string | null;
  code: string;
  severity: 'warning' | 'violation';
  findingCount: number;
  affectedEmployees: number;
}

export interface ViolationsSummary {
  from: string;
  to: string;
  /** Mindestgruppengroesse: kleinere Orgeinheiten werden nicht ausgewiesen. */
  kAnonymity: number;
  totalEmployees: number;
  rows: ViolationSummaryRow[];
}

/** Sonn-/Feiertagsruhe-Report (B-06) je Mitarbeitendem. */
export interface SundayRestEntry {
  employeeId: string;
  displayName: string;
  date: string;
  findings: Finding[];
}

/** Durchschnittspruefung (B-01/B-04) zum Stichtag. */
export interface AveragingEntry {
  employeeId: string;
  displayName: string;
  nightWorker: boolean;
  windowFrom: string;
  windowTo: string;
  findings: Finding[];
}

/** G-04: Erfassungsluecke (verspaetete Aufzeichnung oder unaufgeloeste Schicht). */
export interface RecordingGapEntry {
  employeeId: string;
  displayName: string;
  /** Tag der Arbeitsleistung (UTC-Tag des Ereignisses bzw. Abrechnungstag). */
  date: string;
  kind: 'late_recording' | 'unresolved_shift';
  /** Verzug in vollen Tagen (bei unaufgeloesten Schichten: Alter der Schicht). */
  delayDays: number;
}

export interface BalanceListEntry {
  employeeId: string;
  displayName: string;
  balances: AccountBalance[];
}

@Injectable()
export class ReportingService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly workLocations: WorkLocationService,
    private readonly rules: RuleResolutionService,
  ) {}

  /**
   * G-04 (Paragraf 16 Abs. 2 ArbZG / Paragraf 17 MiLoG): Aufzeichnung
   * spaetestens 7 Tage nach der Arbeitsleistung. Der Report nennt je
   * Mitarbeitendem und Tag verspaetete Aufzeichnungen (created_at mehr als
   * 7 Tage nach occurred_at) sowie unaufgeloeste Schichten aelter als
   * 7 Tage (deren Aufzeichnung ist unvollstaendig).
   */
  async recordingGaps(from: string, to: string): Promise<RecordingGapEntry[]> {
    const ctx = this.tenantContext.require();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const { rows, names } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const stamps = await tx
        .select()
        .from(stampEvents)
        .where(and(eq(stampEvents.tenantId, ctx.tenantId), rangeWhere(stampEvents.occurredAt, from, to)))
        .orderBy(asc(stampEvents.employeeId), asc(stampEvents.occurredAt));
      const emps = await tx
        .select()
        .from(employees)
        .where(eq(employees.tenantId, ctx.tenantId));
      return { rows: stamps, names: new Map(emps.map((e) => [e.id, e.displayName])) };
    });

    const entries = new Map<string, RecordingGapEntry>();
    const push = (entry: RecordingGapEntry): void => {
      const key = `${entry.employeeId}|${entry.date}|${entry.kind}`;
      const existing = entries.get(key);
      if (!existing || entry.delayDays > existing.delayDays) entries.set(key, entry);
    };

    // Verspaetete Aufzeichnungen (je Ereignis; Dedupe je Mitarbeitendem/Tag).
    for (const row of rows) {
      const displayName = names.get(row.employeeId);
      if (!displayName) continue;
      const date = row.occurredAt.toISOString().slice(0, 10);
      if (date < from || date > to) continue;
      const delayDays = Math.floor(
        (row.createdAt.getTime() - row.occurredAt.getTime()) / DAY_MS,
      );
      if (delayDays > 7) {
        push({ employeeId: row.employeeId, displayName, date, kind: 'late_recording', delayDays });
      }
    }

    // Unaufgeloeste Schichten aelter als 7 Tage (ADR-0019).
    const byEmployee = new Map<string, StampEventRow[]>();
    for (const row of rows) {
      const bucket = byEmployee.get(row.employeeId) ?? [];
      bucket.push(row);
      byEmployee.set(row.employeeId, bucket);
    }
    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();
    const now = new Date();
    for (const [employeeId, empRows] of byEmployee) {
      const displayName = names.get(employeeId);
      if (!displayName) continue;
      const resolved = await this.workLocations.resolve(employeeId, from);
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, employeeId, memberships),
        birthDates.get(employeeId) ?? null,
      );
      const shifts = foldShifts(trimLeadingWindowCut(empRows.map(toStampEvent)));
      for (const shift of shifts) {
        const day = shiftAccountingDay(shift, resolved.timeZone);
        if (day < from || day > to) continue;
        const graceMs = packageFor(day).params.openShiftGraceMinutes * 60_000;
        if (shiftResolution(shift, now, graceMs) !== 'unresolved') continue;
        const ageDays = Math.floor((now.getTime() - shift.startAt.getTime()) / DAY_MS);
        if (ageDays > 7) {
          push({ employeeId, displayName, date: day, kind: 'unresolved_shift', delayDays: ageDays });
        }
      }
    }
    return [...entries.values()].sort((a, b) =>
      a.date === b.date ? a.displayName.localeCompare(b.displayName) : a.date.localeCompare(b.date),
    );
  }

  /** A-07: zugeordnetes Arbeitszeitmodell des Mitarbeitenden (oder null). */
  private async workTimeModelFor(employeeId: string): Promise<WorkTimeModelRow | null> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const emp = (
        await tx
          .select()
          .from(employees)
          .where(and(eq(employees.tenantId, ctx.tenantId), eq(employees.id, employeeId)))
      )[0];
      if (!emp?.workTimeModelId) return null;
      const model = (
        await tx
          .select()
          .from(workTimeModels)
          .where(and(eq(workTimeModels.tenantId, ctx.tenantId), eq(workTimeModels.id, emp.workTimeModelId)))
      )[0];
      return model ?? null;
    });
  }

  /** Stundenzettel: je Tag gearbeitete/pausierte Minuten und ArbZG-Befunde. */
  async timesheet(employeeId: string, from: string, to: string): Promise<Timesheet> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const base = await tx
        .select()
        .from(stampEvents)
        .where(
          and(
            eq(stampEvents.tenantId, ctx.tenantId),
            eq(stampEvents.employeeId, employeeId),
            rangeWhere(stampEvents.occurredAt, from, to),
          ),
        )
        .orderBy(asc(stampEvents.occurredAt));
      // Korrektur-Abschluss: eine Korrektur ausserhalb des Fensters darf ihr
      // Original hier nicht wieder wirksam werden lassen (Doppelzaehlung).
      return closeOverCorrections(base, stampCorrectorFetcher(tx, ctx.tenantId, employeeId));
    });

    const packageFor = await this.rules.resolverFor(employeeId);
    const days = await this.aggregateDays(employeeId, rows, from, to, packageFor);
    // A-07: Sollzeit-Annotation NUR im Stundenzettel. Vertrauensarbeitszeit
    // (trust_based) traegt bewusst keine Soll-/Abweichungswerte; die
    // ArbZG-Befunde der Tage bleiben davon unberuehrt.
    const model = await this.workTimeModelFor(employeeId);
    const annotated = days.map((d) => {
      if (!model || model.trustBased || d.date < model.validFrom || (model.validTo !== null && d.date > model.validTo)) {
        return { ...d, targetMinutes: null, deviationMinutes: null };
      }
      // Index 0 = Montag (ISO-Wochentag).
      const weekday = (new Date(`${d.date}T00:00:00Z`).getUTCDay() + 6) % 7;
      const target = model.targetMinutes[weekday] ?? 0;
      return { ...d, targetMinutes: target, deviationMinutes: d.workedMinutes - target };
    });
    return {
      employeeId,
      from,
      to,
      days: annotated,
      totalWorkedMinutes: annotated.reduce((s, d) => s + d.workedMinutes, 0),
      totalBreakMinutes: annotated.reduce((s, d) => s + d.breakMinutes, 0),
      overtimeWeeks: summarizeOvertime(
        days.map((d) => ({ date: d.date, workedMinutes: d.workedMinutes })),
        packageFor,
      ),
    };
  }

  /** Verstoßreport: alle Tage mit ArbZG-Befunden je Mitarbeitenden im Zeitraum. */
  async violations(
    from: string,
    to: string,
    // I-02: Filter nach Organisationseinheit und Verstossart (Finding-Code).
    filter?: { orgUnitId?: string; code?: string },
  ): Promise<ViolationEntry[]> {
    const ctx = this.tenantContext.require();
    const { rows, names, allowedIds } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const base = await tx
        .select()
        .from(stampEvents)
        .where(and(eq(stampEvents.tenantId, ctx.tenantId), rangeWhere(stampEvents.occurredAt, from, to)))
        .orderBy(asc(stampEvents.occurredAt));
      // Korrektur-Abschluss (mandantenweit, siehe timesheet()).
      const stamps = await closeOverCorrections(base, stampCorrectorFetcher(tx, ctx.tenantId));
      const emps = await tx
        .select()
        .from(employees)
        .where(eq(employees.tenantId, ctx.tenantId));
      // I-02: Orgeinheits-Filter wirkt ueber die Zuordnung der Mitarbeitenden.
      const allowed = filter?.orgUnitId
        ? new Set(emps.filter((e) => e.orgUnitId === filter.orgUnitId).map((e) => e.id))
        : null;
      return {
        rows: stamps,
        names: new Map(emps.map((e) => [e.id, e.displayName])),
        allowedIds: allowed,
      };
    });

    const byEmployee = new Map<string, StampEventRow[]>();
    for (const row of rows) {
      const bucket = byEmployee.get(row.employeeId) ?? [];
      bucket.push(row);
      byEmployee.set(row.employeeId, bucket);
    }

    const entries: ViolationEntry[] = [];
    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();
    for (const [employeeId, empRows] of byEmployee) {
      const displayName = names.get(employeeId);
      // Nur reale Mitarbeitende: Stempel ohne zugehoerigen Mitarbeiterdatensatz
      // (z. B. Import-/Testartefakte) gehoeren nicht in den Verstoszreport und
      // wuerden sonst als rohe UUID erscheinen.
      if (!displayName) continue;
      if (allowedIds && !allowedIds.has(employeeId)) continue;
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, employeeId, memberships),
        birthDates.get(employeeId) ?? null,
      );
      for (const day of await this.aggregateDays(employeeId, empRows, from, to, packageFor)) {
        // I-02: Verstossart-Filter (Finding-Code).
        const findings = filter?.code
          ? day.findings.filter((f) => f.code === filter.code)
          : day.findings;
        if (findings.length > 0) {
          entries.push({ employeeId, displayName, date: day.date, findings });
        }
      }
      // B-03 (§ 5 Abs. 2): verkuerzte Ruhezeiten brauchen ihren 12-h-Ausgleich
      // binnen Frist - Warnung vor Fristablauf, Verstoss nach Fristablauf.
      const shifts = foldShifts(trimLeadingWindowCut(empRows.map(toStampEvent)));
      const restFindings = evaluateRestCompensation(
        restPeriodsFromShifts(shifts),
        to,
        packageFor,
        new Date(),
      ).filter((r) => r.date >= from && r.date <= to);
      for (const r of restFindings) {
        if (filter?.code && r.finding.code !== filter.code) continue;
        entries.push({ employeeId, displayName, date: r.date, findings: [r.finding] });
      }
    }
    return entries.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  }

  /**
   * Sonn-/Feiertagsruhe (B-06, §§ 9-11 ArbZG) fuer ein Kalenderjahr:
   * beschaeftigungsfreie Sonntage, Ersatzruhetag-Fristen mit Warnung VOR
   * Fristablauf. Feiertage einsatzortscharf (Bundesland, C-08).
   */
  /**
   * H-03: Verstossbericht fuer den Betriebsrat - AGGREGIERT. Zahlen je
   * Organisationseinheit und Verstossart, dazu die Gesamtzeile des
   * Mandanten; bewusst ohne Einzelleistungsdaten. k-Anonymitaet wie H-01:
   * Orgeinheiten mit weniger als K Mitgliedern erscheinen nicht als eigene
   * Zeile (Rueckschlussrisiko), ihre Verstoesse zaehlen nur im Gesamt.
   */
  async violationsSummary(from: string, to: string): Promise<ViolationsSummary> {
    const ctx = this.tenantContext.require();
    const entries = await this.violations(from, to);
    const { emps, units } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const empRows = await tx
        .select({ id: employees.id, orgUnitId: employees.orgUnitId })
        .from(employees)
        .where(eq(employees.tenantId, ctx.tenantId));
      const unitRows = await tx
        .select({ id: orgUnits.id, name: orgUnits.name })
        .from(orgUnits)
        .where(eq(orgUnits.tenantId, ctx.tenantId));
      return { emps: empRows, units: unitRows };
    });
    const unitOf = new Map(emps.map((e) => [e.id, e.orgUnitId]));
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const unitSize = new Map<string, number>();
    for (const e of emps) {
      if (e.orgUnitId) unitSize.set(e.orgUnitId, (unitSize.get(e.orgUnitId) ?? 0) + 1);
    }

    type Bucket = { findingCount: number; employees: Set<string> };
    // Schluessel: `${orgUnitId ?? ''}|${code}|${severity}`; '' = Gesamt.
    const buckets = new Map<string, Bucket>();
    const add = (unit: string | null, code: string, severity: string, employeeId: string) => {
      const key = `${unit ?? ''}|${code}|${severity}`;
      const bucket = buckets.get(key) ?? { findingCount: 0, employees: new Set<string>() };
      bucket.findingCount += 1;
      bucket.employees.add(employeeId);
      buckets.set(key, bucket);
    };
    for (const entry of entries) {
      const unit = unitOf.get(entry.employeeId) ?? null;
      for (const finding of entry.findings) {
        add(null, finding.code, finding.severity, entry.employeeId);
        if (unit && (unitSize.get(unit) ?? 0) >= K_ANONYMITY) {
          add(unit, finding.code, finding.severity, entry.employeeId);
        }
      }
    }

    const rows: ViolationSummaryRow[] = [];
    if (emps.length >= K_ANONYMITY) {
      for (const [key, bucket] of buckets) {
        const [unit, code, severity] = key.split('|') as [string, string, 'warning' | 'violation'];
        rows.push({
          orgUnitId: unit === '' ? null : unit,
          orgUnitName: unit === '' ? null : (unitName.get(unit) ?? null),
          code,
          severity,
          findingCount: bucket.findingCount,
          affectedEmployees: bucket.employees.size,
        });
      }
    }
    rows.sort((a, b) =>
      (a.orgUnitName ?? '') === (b.orgUnitName ?? '')
        ? a.code.localeCompare(b.code)
        : (a.orgUnitName ?? '').localeCompare(b.orgUnitName ?? ''),
    );
    return { from, to, kAnonymity: K_ANONYMITY, totalEmployees: emps.length, rows };
  }

  async sundayRestReport(year: number): Promise<SundayRestEntry[]> {
    const ctx = this.tenantContext.require();
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();

    const { rows, names } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const base = await tx
        .select()
        .from(stampEvents)
        .where(and(eq(stampEvents.tenantId, ctx.tenantId), rangeWhere(stampEvents.occurredAt, from, to)))
        .orderBy(asc(stampEvents.occurredAt));
      const stamps = await closeOverCorrections(base, stampCorrectorFetcher(tx, ctx.tenantId));
      const emps = await tx.select().from(employees).where(eq(employees.tenantId, ctx.tenantId));
      return { rows: stamps, names: new Map(emps.map((e) => [e.id, e.displayName])) };
    });
    const byEmployee = new Map<string, StampEventRow[]>();
    for (const row of rows) {
      const bucket = byEmployee.get(row.employeeId) ?? [];
      bucket.push(row);
      byEmployee.set(row.employeeId, bucket);
    }

    const today = new Date().toISOString().slice(0, 10);
    const now = new Date();
    const entries: SundayRestEntry[] = [];
    for (const [employeeId, empRows] of byEmployee) {
      const displayName = names.get(employeeId);
      if (!displayName) continue;
      const resolved = await this.workLocations.resolve(employeeId, from);
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, employeeId, memberships),
        birthDates.get(employeeId) ?? null,
      );
      const rangeEnd = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + RANGE_PAD_MS);
      const materializeAt = now.getTime() < rangeEnd.getTime() ? now : rangeEnd;
      const days = buildAccountingDays(
        empRows.map(toStampEvent),
        resolved.timeZone,
        packageFor,
        materializeAt,
      ).filter((d) => d.date >= from && d.date <= to);
      // C-08: Feiertag haengt am EINSATZORT (Bundesland + Gemeinde-Schluessel).
      const land = resolved.countryCode === 'DE' ? (resolved.stateCode as Bundesland | null) : null;
      const isHoliday = (date: string): boolean =>
        isHolidayAtLocation(date, {
          stateCode: land,
          municipalHolidayKeys: resolved.municipalHolidayKeys,
        });
      const findings = evaluateSundayHolidayRest(
        days.map((d) => ({ date: d.date, workedMinutes: d.workedMinutes })),
        isHoliday,
        packageFor,
        today,
      );
      for (const f of findings) {
        entries.push({ employeeId, displayName, date: f.date, findings: [f.finding] });
      }
    }
    return entries.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  }

  /**
   * Werktaeglicher 8-h-Durchschnitt zum Stichtag (B-01, § 3 ArbZG);
   * Nachtarbeitnehmer mit der kuerzeren Periode nach § 6 Abs. 2 (B-04).
   * Rueckblickendes Fenster - eine Ueberschreitung ist ein sicherer Verstoss.
   */
  async workingTimeAverages(to: string): Promise<AveragingEntry[]> {
    const ctx = this.tenantContext.require();
    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();

    const emps = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select({
          id: employees.id,
          displayName: employees.displayName,
          nightWorker: employees.nightWorker,
        })
        .from(employees)
        .where(eq(employees.tenantId, ctx.tenantId));
    });

    // Fenster je Mitarbeitendem; geladen wird einmal ueber das weiteste.
    const windows = new Map<string, { from: string; to: string }>();
    const resolvers = new Map<string, ReturnType<RuleResolutionService['buildResolver']>>();
    let minFrom = to;
    for (const emp of emps) {
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, emp.id, memberships),
        birthDates.get(emp.id) ?? null,
      );
      resolvers.set(emp.id, packageFor);
      const window = averagingWindow(to, packageFor(to).params, emp.nightWorker);
      windows.set(emp.id, window);
      if (window.from < minFrom) minFrom = window.from;
    }

    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const base = await tx
        .select()
        .from(stampEvents)
        .where(and(eq(stampEvents.tenantId, ctx.tenantId), rangeWhere(stampEvents.occurredAt, minFrom, to)))
        .orderBy(asc(stampEvents.occurredAt));
      return closeOverCorrections(base, stampCorrectorFetcher(tx, ctx.tenantId));
    });
    const byEmployee = new Map<string, StampEventRow[]>();
    for (const row of rows) {
      const bucket = byEmployee.get(row.employeeId) ?? [];
      bucket.push(row);
      byEmployee.set(row.employeeId, bucket);
    }

    const entries: AveragingEntry[] = [];
    const now = new Date();
    for (const emp of emps) {
      const window = windows.get(emp.id)!;
      const packageFor = resolvers.get(emp.id)!;
      const empRows = byEmployee.get(emp.id) ?? [];
      if (empRows.length === 0) continue;
      const resolved = await this.workLocations.resolve(emp.id, window.from);
      const rangeEnd = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + RANGE_PAD_MS);
      const materializeAt = now.getTime() < rangeEnd.getTime() ? now : rangeEnd;
      const days = buildAccountingDays(
        empRows.map(toStampEvent),
        resolved.timeZone,
        packageFor,
        materializeAt,
      ).filter((d) => d.date >= window.from && d.date <= to);
      const findings = evaluateWorkingTimeAverage(
        days.map((d) => ({ date: d.date, workedMinutes: d.workedMinutes })),
        to,
        packageFor,
        emp.nightWorker,
      );
      if (findings.length > 0) {
        entries.push({
          employeeId: emp.id,
          displayName: emp.displayName,
          nightWorker: emp.nightWorker,
          windowFrom: window.from,
          windowTo: to,
          findings,
        });
      }
    }
    return entries;
  }

  /** Saldenliste: Kontosalden aller Mitarbeitenden des Mandanten. */
  async balanceList(): Promise<BalanceListEntry[]> {
    const ctx = this.tenantContext.require();
    const { emps, txns } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const employeeRows = await tx
        .select()
        .from(employees)
        .where(eq(employees.tenantId, ctx.tenantId))
        .orderBy(asc(employees.displayName));
      const transactionRows = await tx
        .select()
        .from(accountTransactions)
        .where(eq(accountTransactions.tenantId, ctx.tenantId));
      return { emps: employeeRows, txns: transactionRows };
    });

    const byEmployee = new Map<string, AccountTransactionRow[]>();
    for (const t of txns) {
      const bucket = byEmployee.get(t.employeeId) ?? [];
      bucket.push(t);
      byEmployee.set(t.employeeId, bucket);
    }

    return emps.map((e) => ({
      employeeId: e.id,
      displayName: e.displayName,
      balances: computeBalances(
        (byEmployee.get(e.id) ?? []).map((t) => ({
          account: t.account,
          amount: t.amount,
          effectiveDate: t.effectiveDate,
          reason: t.reason ?? undefined,
        })),
      ),
    }));
  }

  /**
   * Bewertet die Schichten je ABRECHNUNGSTAG (lokaler Tag des Schichtbeginns
   * in der Einsatzort-Zeitzone, ADR-0018) und liefert nur Tage im Zeitraum
   * [from, to]. Nachtschichten bleiben ganze Schichten (K-02/K-03); die
   * Ruhezeit verkettet schichtuebergreifend. Offene Segmente werden zum
   * Zeitraumende bzw. "jetzt" geschlossen (das Fruehere von beiden), damit
   * historische Zeitraeume deterministisch bleiben.
   */
  private async aggregateDays(
    employeeId: string,
    rows: StampEventRow[],
    from: string,
    to: string,
    packageFor: RulePackageResolver,
  ): Promise<TimesheetDay[]> {
    // Einsatzort-Zeitzone je Mitarbeitendem (Aufloesung zum Zeitraumbeginn;
    // unterjaehrige Zuordnungswechsel innerhalb des Zeitraums: Schnitt 4).
    const resolved = await this.workLocations.resolve(employeeId, from);
    const rangeEnd = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 48 * 60 * 60 * 1000);
    const now = new Date();
    const materializeAt = now.getTime() < rangeEnd.getTime() ? now : rangeEnd;

    const days = buildAccountingDays(
      rows.map(toStampEvent),
      resolved.timeZone,
      packageFor,
      materializeAt,
    )
      .filter((day) => day.date >= from && day.date <= to)
      .map((day) => ({
        date: day.date,
        workedMinutes: day.workedMinutes,
        breakMinutes: day.breakMinutes,
        // A-07: Sollzeit-Annotation erfolgt nur im Stundenzettel (timesheet()).
        targetMinutes: null as number | null,
        deviationMinutes: null as number | null,
        findings: day.findings,
      }));
    // B-11: Wochenmaxima (nur im 'weekly'-Modus meldend); Befund haengt am
    // letzten geladenen Tag der Kalenderwoche.
    for (const weekly of evaluateWeeklyWorkTime(days, packageFor)) {
      days.find((d) => d.date === weekly.date)?.findings.push(weekly.finding);
    }
    return days;
  }
}
