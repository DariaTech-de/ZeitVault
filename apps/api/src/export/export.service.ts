import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, gte, isNull, lt, lte, or, sql } from 'drizzle-orm';
import {
  type DatevMapping,
  type PayrollAggregate,
  type PayrollCategory,
  type StampEvent,
  addIsoDays,
  allocateWorkMinutesByMonth,
  buildAccountingDays,
  countWorkingDays,
  mapToLineItems,
  materializeShift,
  shiftResolution,
  payrollAdapter,
  totalMinutes,
} from '@zeitvault/domain';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import { mergeAbsencePolicies } from '../absence/absence-policy.service';
import {
  type ExportJobRow,
  type PayrollPeriodRow,
  type StampEventRow,
  absenceRequests,
  absenceTypeConfigs,
  accountTransactions,
  employees,
  exportJobs,
  payrollPeriods,
  projectTimeEntries,
  projects,
  workTimeModels,
  ruleSets,
  stampEvents,
} from '../db/schema';
import { DB, type Database } from '../db/tokens';
import { periodEndExclusive, periodStart } from '../period/period.service';
import { PayrollMappingService } from './payroll-mapping.service';
import { VacationService } from '../vacation/vacation.service';
import { RuleResolutionService } from '../rules/rule-resolution.service';
import { closeOverCorrections, stampCorrectorFetcher } from '../stamping/event-window';
import { WorkLocationService } from '../work-location/work-location.service';
import { type GobdRecord, checksum, serializeGobd } from './export.serialize';

/**
 * E-07: Abrechnungskategorie je Abwesenheitsart - Urlaub/Krankheit behalten
 * ihre eigene Kategorie, alle uebrigen BEZAHLTEN Arten laufen unter
 * 'special'; UNBEZAHLTE Arten (paid=false, z. B. Elternzeit) erzeugen
 * keine Entgeltfortzahlungs-Zeile.
 */
function absenceCategoryFor(type: string): PayrollCategory {
  if (type === 'vacation' || type === 'sick') return type;
  return 'special';
}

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

export interface ExportResult {
  jobId: string;
  kind: 'gobd_time' | 'payroll_generic' | 'accrual_basis' | 'kug_evidence';
  format: 'csv' | 'json';
  from: string;
  to: string;
  rowCount: number;
  checksum: string;
  content: string;
}

function toRecord(row: StampEventRow): GobdRecord {
  return {
    tenant_id: row.tenantId,
    employee_id: row.employeeId,
    event_id: row.id,
    kind: row.kind,
    occurred_at: row.occurredAt.toISOString(),
    source: row.source,
    corrects_event_id: row.correctsEventId,
    correction_reason: row.correctionReason,
    client_event_id: row.clientEventId,
    created_at: row.createdAt.toISOString(),
  };
}

/**
 * F-05/ADR-0020: created_at-Kappung fuer eingefrorene Perioden. Der Monat
 * eines Ereignisses wird - konsistent zur DB-Schranke aus Migration 0029 -
 * ueber die UTC-Grenze bestimmt; fuer eingefrorene Monate zaehlen nur
 * Ereignisse mit created_at <= frozen_at. Der Datenstand des Ursprungsmonats
 * ist damit dauerhaft fixiert; spaetere Korrekturen speisen die
 * Retro-Differenz (F-04).
 */
function utcMonthOf(at: Date): string {
  return at.toISOString().slice(0, 7);
}

function frozenCutoffs(periods: readonly PayrollPeriodRow[]): Map<string, Date> {
  const map = new Map<string, Date>();
  for (const p of periods) {
    if (p.status === 'frozen' && p.frozenAt) map.set(p.period, p.frozenAt);
  }
  return map;
}

function capToFrozen(rows: readonly StampEventRow[], cutoffs: Map<string, Date>): StampEventRow[] {
  if (cutoffs.size === 0) return [...rows];
  return rows.filter((row) => {
    const cutoff = cutoffs.get(utcMonthOf(row.occurredAt));
    return !cutoff || row.createdAt.getTime() <= cutoff.getTime();
  });
}

/** Ganze Tage ohne Nachkommastellen, sonst mit bis zu zwei (z. B. 20 / 16.67). */
function formatDays(days: number): string {
  const hundredths = Math.round(days * 100);
  return hundredths % 100 === 0 ? String(hundredths / 100) : (hundredths / 100).toFixed(2);
}

@Injectable()
export class ExportService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
    private readonly workLocations: WorkLocationService,
    private readonly rules: RuleResolutionService,
    private readonly payrollMappings: PayrollMappingService,
    @Optional() private readonly vacation?: VacationService,
  ) {}

  /**
   * I-01 (Paragraf 249 HGB): Bewertungsbasis fuer Urlaubs- und
   * Ueberstundenrueckstellungen zum Stichtag. Je Mitarbeitendem: offene
   * Urlaubstage x Tagessatz und Ueberstundensaldo x Stundensatz, Geld als
   * Cent-Integer (C-06). Der Tagessatz ist Stundensatz x (vertragliche
   * Wochenminuten / Urlaubs-Arbeitstage je Woche); fehlt Grundlohn oder
   * Vertragsmass, bleiben die Mengen OHNE Betrag (kein stiller 8-h-Default).
   * Hinweis: betriebswirtschaftliche Bewertungsbasis, ersetzt keine
   * Rechts- oder Steuerberatung.
   */
  async runAccruals(asOf: string): Promise<ExportResult> {
    if (!this.vacation) {
      throw new Error('Urlaubsdienst nicht verfuegbar.');
    }
    const ctx = this.tenantContext.require();
    const year = Number(asOf.slice(0, 4));

    const { emps, accountRows } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const emps = await tx
        .select()
        .from(employees)
        .where(eq(employees.tenantId, ctx.tenantId))
        .orderBy(asc(employees.personnelNumber));
      const accountRows = await tx
        .select()
        .from(accountTransactions)
        .where(
          and(
            eq(accountTransactions.tenantId, ctx.tenantId),
            eq(accountTransactions.account, 'overtime'),
            lte(accountTransactions.effectiveDate, asOf),
          ),
        );
      return { emps, accountRows };
    });
    const overtimeByEmployee = new Map<string, number>();
    for (const row of accountRows) {
      overtimeByEmployee.set(row.employeeId, (overtimeByEmployee.get(row.employeeId) ?? 0) + row.amount);
    }

    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();

    const lines: string[] = [
      'personnel_number,vacation_days_open,vacation_day_rate_cents,vacation_accrual_cents,overtime_minutes,hourly_rate_cents,overtime_accrual_cents',
    ];
    for (const emp of emps) {
      const hourly = emp.hourlyBaseWageCents;
      // Offene Urlaubstage (inkl. nicht verfallenem Uebertrag) zum Stichtag.
      let vacationDaysOpen: number | null = null;
      let workdaysPerWeek: number | null = null;
      try {
        const summary = await this.vacation.summary(emp.id, year, asOf);
        vacationDaysOpen = summary.remainingDays;
        workdaysPerWeek = summary.workdaysPerWeek;
      } catch {
        // Ohne Urlaubsprofil keine Urlaubszeile - Ueberstunden bleiben.
      }
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, emp.id, memberships),
        birthDates.get(emp.id) ?? null,
      );
      const contractual = packageFor(asOf).params.contractualWeeklyMinutes;

      // Tagessatz NUR bei vollstaendiger Bewertungsgrundlage (EINE Rundung je Wert).
      let dayRate: number | null = null;
      if (hourly !== null && hourly > 0 && contractual > 0 && workdaysPerWeek && workdaysPerWeek > 0) {
        dayRate = Math.round((hourly * contractual) / (workdaysPerWeek * 60));
      }
      const daysHundredths = vacationDaysOpen !== null ? Math.round(vacationDaysOpen * 100) : null;
      const vacationAccrual =
        dayRate !== null && daysHundredths !== null ? Math.round((daysHundredths * dayRate) / 100) : null;
      const overtimeMinutes = overtimeByEmployee.get(emp.id) ?? 0;
      const overtimeAccrual =
        hourly !== null && hourly > 0 ? Math.round((overtimeMinutes * hourly) / 60) : null;
      lines.push(
        [
          emp.personnelNumber,
          vacationDaysOpen !== null ? formatDays(vacationDaysOpen) : '',
          dayRate !== null ? String(dayRate) : '',
          vacationAccrual !== null ? String(vacationAccrual) : '',
          String(overtimeMinutes),
          hourly !== null ? String(hourly) : '',
          overtimeAccrual !== null ? String(overtimeAccrual) : '',
        ].join(','),
      );
    }
    const content = lines.join('\n');
    const sum = checksum(content);
    const job = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const inserted = await tx
        .insert(exportJobs)
        .values({
          tenantId: ctx.tenantId,
          kind: 'accrual_basis',
          periodFrom: asOf,
          periodTo: asOf,
          format: 'csv',
          rowCount: emps.length,
          checksum: sum,
          requestedBy: ctx.userId,
          content,
        })
        .returning();
      return inserted[0];
    });
    if (!job) {
      throw new Error('Rueckstellungsexport konnte nicht protokolliert werden.');
    }
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'export.run',
      actorId: ctx.userId,
      subjectType: 'export_job',
      subjectId: job.id,
      payload: { kind: 'accrual_basis', asOf, rowCount: emps.length, checksum: sum },
    });
    return {
      jobId: job.id,
      kind: 'accrual_basis',
      format: 'csv',
      from: asOf,
      to: asOf,
      rowCount: emps.length,
      checksum: sum,
      content,
    };
  }

  /**
   * Erzeugt einen reproduzierbaren GoBD-Prüfexport der Stempel-Rohdaten im
   * Zeitraum, protokolliert ihn als unveränderlichen ExportJob mit Prüfsumme und
   * schreibt ein AuditEvent 'export.run' (Kern-Invariante 2). Gleiche Daten +
   * gleicher Zeitraum + gleiches Format ergeben dieselbe Prüfsumme.
   */
  async runGobd(from: string, to: string, format: 'csv' | 'json'): Promise<ExportResult> {
    const ctx = this.tenantContext.require();
    // BEWUSST UTC-Periodengrenzen: der GoBD-Pruefexport ist ein ROHDATEN-Export
    // (alle Ereignisse eines Zeitfensters, reproduzierbar per Pruefsumme). Die
    // fachliche Zuordnung zu Abrechnungstagen erfolgt im Lohnexport (ADR-0018).
    const start = new Date(`${from}T00:00:00.000Z`);
    const endExclusive = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000);

    const { job, rowCount, sum, content } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const rows = await tx
        .select()
        .from(stampEvents)
        .where(
          and(
            eq(stampEvents.tenantId, ctx.tenantId),
            gte(stampEvents.occurredAt, start),
            lt(stampEvents.occurredAt, endExclusive),
          ),
        )
        // Stabile Sortierung -> reproduzierbarer Inhalt/Prüfsumme.
        .orderBy(asc(stampEvents.employeeId), asc(stampEvents.occurredAt), asc(stampEvents.id));

      const content = serializeGobd(rows.map(toRecord), format);
      const sum = checksum(content);
      const inserted = await tx
        .insert(exportJobs)
        .values({
          tenantId: ctx.tenantId,
          kind: 'gobd_time',
          periodFrom: from,
          periodTo: to,
          format,
          rowCount: rows.length,
          checksum: sum,
          requestedBy: ctx.userId,
          // F-05: Inhalt aufbewahren (Byte-Anker).
          content,
        })
        .returning();
      return { job: inserted[0], rowCount: rows.length, sum, content };
    });

    if (!job) {
      throw new Error('Export konnte nicht protokolliert werden.');
    }
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'export.run',
      actorId: ctx.userId,
      subjectType: 'export_job',
      subjectId: job.id,
      payload: { kind: 'gobd_time', from, to, format, rowCount, checksum: sum },
    });

    return { jobId: job.id, kind: 'gobd_time', format, from, to, rowCount, checksum: sum, content };
  }

  /**
   * Generischer Lohnexport (D3-Gerüst). Aggregiert je Mitarbeitenden die
   * Arbeitszeit (Minuten) und genehmigte Abwesenheiten (Arbeitstage) im Zeitraum
   * und bildet sie über die mandantenseitige Mapping-Tabelle auf
   * Abrechnungsschlüssel ab. Ausgabe ist ein GENERISCHES, neutrales CSV - KEIN
   * DATEV-Datensatzformat (CLAUDE.md §9). Wird wie der GoBD-Export als
   * unveränderlicher ExportJob mit Prüfsumme protokolliert (export.run).
   *
   * C-11: Das Mapping kommt aus der PERSISTIERTEN, mandantenspezifischen
   * Tabelle (Admin-Pflege) - nicht aus dem Request. Eine Aenderung dort ist
   * ohne Deployment beim naechsten Export wirksam.
   */
  async runPayroll(
    from: string,
    to: string,
    // F-02: Exportziel aus der Adapter-Registry (Default: neutrales CSV).
    target: string = 'generic_csv',
  ): Promise<ExportResult & { unmapped: Array<{ category: PayrollCategory; value: number }> }> {
    const ctx = this.tenantContext.require();
    const mapping = await this.payrollMappings.getMapping();
    const { aggregates: rawAggregates, frozen } = await this.aggregatePayroll(from, to);
    // I-03: Arbeitszeit (work_time) wird nach Projektbuchungen auf
    // Kostenstellen/Kostentraeger aufgeteilt; der Rest laeuft auf die
    // Default-Kostenstelle des Mitarbeitenden. Retro-Differenzzeilen (F-04)
    // bleiben bewusst ungesplittet: ihre Delta-Bildung arbeitet je
    // (personnelNumber, category, unit) und eine Differenz-Minute laesst
    // sich keiner einzelnen Projektbuchung mehr zuordnen.
    const aggregates = await this.splitWorkTimeByCostCenter(rawAggregates, from, to);
    // F-05: Liegt der Zeitraum vollstaendig in EINER eingefrorenen Periode,
    // dokumentiert data_cutoff die angewandte created_at-Kappung.
    const singleMonth = from.slice(0, 7) === to.slice(0, 7) ? from.slice(0, 7) : null;
    const dataCutoff =
      (singleMonth &&
        frozen.find((p) => p.period === singleMonth && p.status === 'frozen')?.frozenAt) ||
      null;
    // F-04 (ADR-0020): Retro-Differenzen frueherer eingefrorener Perioden -
    // nur fuer Ein-Monats-Laeufe (der normale Abrechnungslauf); Zielstand ist
    // die Kappung dieses Monats (frozen_at) bzw. der Lauf-Zeitpunkt.
    const retro = singleMonth
      ? await this.retroAggregates(singleMonth, frozen, dataCutoff ?? new Date())
      : [];
    const { items, unmapped } = mapToLineItems([...aggregates, ...retro], mapping);
    const adapter = payrollAdapter(target);
    const content = adapter.serialize(items, { from, to });
    const sum = checksum(content);

    const job = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const inserted = await tx
        .insert(exportJobs)
        .values({
          tenantId: ctx.tenantId,
          kind: 'payroll_generic',
          periodFrom: from,
          periodTo: to,
          format: 'csv',
          rowCount: items.length,
          checksum: sum,
          requestedBy: ctx.userId,
          // F-05: Inhalt aufbewahren; Kappung dokumentieren.
          content,
          dataCutoff,
        })
        .returning();
      return inserted[0];
    });
    if (!job) {
      throw new Error('Lohnexport konnte nicht protokolliert werden.');
    }
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'export.run',
      actorId: ctx.userId,
      subjectType: 'export_job',
      subjectId: job.id,
      payload: { kind: 'payroll_generic', target: adapter.id, from, to, rowCount: items.length, checksum: sum },
    });

    return {
      jobId: job.id,
      kind: 'payroll_generic',
      format: 'csv',
      from,
      to,
      rowCount: items.length,
      checksum: sum,
      content,
      unmapped,
    };
  }

  /**
   * Aggregiert Arbeitszeit (Minuten) und genehmigte Abwesenheiten (Tage) je
   * Mitarbeitenden. Datenstand (F-05/ADR-0020): ohne `capAll` gilt je
   * eingefrorenem Monat die created_at-Kappung an dessen `frozen_at`; mit
   * `capAll` wird ALLES an einem festen Zeitpunkt gekappt (Basis der
   * Retro-Differenzrechnung, F-04). Abwesenheiten kappen analog ueber den
   * Entscheidungszeitpunkt (decided_at).
   */
  /**
   * E-08: Kug-Nachweis - Soll-/Ist-Stunden je Mitarbeitendem fuer einen
   * Abrechnungsmonat als exportierbarer, protokollierter Nachweis.
   * BEWUSST OHNE eigene Kug-Berechnung: ob und in welchem Umfang ein
   * Ausfall kurzarbeitsbedingt ist, entscheidet das Antragsverfahren
   * (Arbeitgeber/Steuerberater). Der Nachweis liefert die Datengrundlage:
   * Soll aus dem Arbeitszeitmodell (OHNE Feiertagsabzug - das Modell kennt
   * keine Feiertage), Ist aus stamp_events (Kategorie work_time, dieselbe
   * Bewertung wie der Lohnexport), genehmigte Abwesenheitstage nach Art
   * getrennt (Mo-Fr-Zaehlung wie im Lohnexport). Vertrauensarbeitszeit:
   * Soll und Differenz bleiben bewusst leer (A-07).
   */
  async runKugEvidence(month: string): Promise<ExportResult> {
    if (!/^\d{4}-\d{2}$/.test(month)) {
      throw new BadRequestException('Erwartet Abrechnungsmonat im Format YYYY-MM.');
    }
    const ctx = this.tenantContext.require();
    const [y, m] = month.split('-').map(Number) as [number, number];
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const from = `${month}-01`;
    const to = `${month}-${String(lastDay).padStart(2, '0')}`;

    const { aggregates } = await this.aggregatePayroll(from, to);
    const actualByPn = new Map<string, number>();
    for (const a of aggregates) {
      if (a.category === 'work_time' && a.unit === 'minutes' && !a.retroPeriod) {
        actualByPn.set(a.personnelNumber, (actualByPn.get(a.personnelNumber) ?? 0) + a.value);
      }
    }

    const { emps, models, absences, policies } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const empRows = await tx.select().from(employees).where(eq(employees.tenantId, ctx.tenantId));
      const modelRows = await tx
        .select()
        .from(workTimeModels)
        .where(eq(workTimeModels.tenantId, ctx.tenantId));
      const absenceRows = await tx
        .select()
        .from(absenceRequests)
        .where(
          and(eq(absenceRequests.tenantId, ctx.tenantId), eq(absenceRequests.status, 'approved')),
        );
      const policyRows = await tx
        .select()
        .from(absenceTypeConfigs)
        .where(eq(absenceTypeConfigs.tenantId, ctx.tenantId));
      return {
        emps: empRows,
        models: modelRows,
        absences: absenceRows,
        policies: mergeAbsencePolicies(policyRows),
      };
    });
    const modelById = new Map(models.map((model) => [model.id, model]));

    const targetFor = (modelId: string | null): number | null => {
      const model = modelId ? modelById.get(modelId) : undefined;
      if (!model || model.trustBased) return null;
      let sum = 0;
      for (let day = 1; day <= lastDay; day++) {
        const date = `${month}-${String(day).padStart(2, '0')}`;
        if (date < model.validFrom || (model.validTo !== null && date > model.validTo)) continue;
        // Index 0 = Montag (ISO-Wochentag), wie in der Timesheet-Annotation.
        const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
        sum += model.targetMinutes[weekday] ?? 0;
      }
      return sum;
    };

    type AbsenceBuckets = { vacation: number; sick: number; otherPaid: number; unpaid: number };
    const absenceByEmp = new Map<string, AbsenceBuckets>();
    for (const a of absences) {
      const fromDate = a.fromDate > from ? a.fromDate : from;
      const toDate = a.toDate < to ? a.toDate : to;
      if (fromDate > toDate) continue;
      const policy = policies.get(a.type as Parameters<typeof policies.get>[0]);
      if (!policy) continue;
      const days = countWorkingDays(fromDate, toDate, () => false);
      const bucket = absenceByEmp.get(a.employeeId) ?? { vacation: 0, sick: 0, otherPaid: 0, unpaid: 0 };
      if (!policy.paid) bucket.unpaid += days;
      else if (a.type === 'vacation') bucket.vacation += days;
      else if (a.type === 'sick') bucket.sick += days;
      else bucket.otherPaid += days;
      absenceByEmp.set(a.employeeId, bucket);
    }

    const header =
      'personnel_number,target_minutes,actual_minutes,difference_minutes,vacation_days,sick_days,other_paid_absence_days,unpaid_absence_days';
    const lines = emps
      .slice()
      .sort((a, b) => a.personnelNumber.localeCompare(b.personnelNumber))
      .map((emp) => {
        const target = targetFor(emp.workTimeModelId);
        const actual = actualByPn.get(emp.personnelNumber) ?? 0;
        const bucket = absenceByEmp.get(emp.id) ?? { vacation: 0, sick: 0, otherPaid: 0, unpaid: 0 };
        return [
          emp.personnelNumber,
          target === null ? '' : String(target),
          String(actual),
          target === null ? '' : String(target - actual),
          bucket.vacation,
          bucket.sick,
          bucket.otherPaid,
          bucket.unpaid,
        ].join(',');
      });
    const content = [header, ...lines].join('\n') + '\n';
    const sum = checksum(content);

    const job = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const inserted = await tx
        .insert(exportJobs)
        .values({
          tenantId: ctx.tenantId,
          kind: 'kug_evidence',
          periodFrom: from,
          periodTo: to,
          format: 'csv',
          rowCount: lines.length,
          checksum: sum,
          requestedBy: ctx.userId,
          content,
        })
        .returning();
      return inserted[0]!;
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'export.run',
      actorId: ctx.userId,
      subjectType: 'export_job',
      subjectId: job.id,
      payload: { kind: 'kug_evidence', month, rowCount: lines.length, checksum: sum },
    });
    return {
      jobId: job.id,
      kind: 'kug_evidence',
      format: 'csv',
      from,
      to,
      rowCount: lines.length,
      checksum: sum,
      content,
    };
  }

  /**
   * I-03: teilt work_time-Aggregate eines Mitarbeitenden nach den im
   * Zeitraum gebuchten Projektminuten auf (Kostenstelle/Kostentraeger des
   * Projekts, bei Projekten ohne Kostenstelle die Default-Kostenstelle des
   * Mitarbeitenden); der nicht projektgebundene Rest laeuft auf die
   * Default-Kostenstelle. Projektbuchungen ueber dem bewerteten
   * Arbeitszeitvolumen werden gekappt - Buchungen sind Zuordnungs-, keine
   * Bewertungsquelle (die Bewertung kommt allein aus stamp_events).
   */
  private async splitWorkTimeByCostCenter(
    aggs: PayrollAggregate[],
    from: string,
    to: string,
  ): Promise<PayrollAggregate[]> {
    const ctx = this.tenantContext.require();
    const { emps, bookings } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const empRows = await tx
        .select({
          id: employees.id,
          personnelNumber: employees.personnelNumber,
          costCenter: employees.costCenter,
        })
        .from(employees)
        .where(eq(employees.tenantId, ctx.tenantId));
      const bookingRows = await tx
        .select({
          employeeId: projectTimeEntries.employeeId,
          minutes: projectTimeEntries.minutes,
          costCenter: projects.costCenter,
          costObject: projects.costObject,
        })
        .from(projectTimeEntries)
        .innerJoin(projects, eq(projectTimeEntries.projectId, projects.id))
        .where(
          and(
            eq(projectTimeEntries.tenantId, ctx.tenantId),
            gte(projectTimeEntries.workDate, from),
            lte(projectTimeEntries.workDate, to),
          ),
        );
      return { emps: empRows, bookings: bookingRows };
    });
    const empByPn = new Map(emps.map((e) => [e.personnelNumber, e]));
    const empById = new Map(emps.map((e) => [e.id, e]));

    type Slice = { costCenter: string | null; costObject: string | null; minutes: number };
    const perEmployee = new Map<string, Map<string, Slice>>();
    for (const b of bookings) {
      const emp = empById.get(b.employeeId);
      if (!emp) continue;
      const costCenter = b.costCenter ?? emp.costCenter ?? null;
      const costObject = b.costObject ?? null;
      const groupKey = `${costCenter ?? ''}|${costObject ?? ''}`;
      const groups = perEmployee.get(b.employeeId) ?? new Map<string, Slice>();
      perEmployee.set(b.employeeId, groups);
      const slice = groups.get(groupKey) ?? { costCenter, costObject, minutes: 0 };
      slice.minutes += b.minutes;
      groups.set(groupKey, slice);
    }

    const out: PayrollAggregate[] = [];
    for (const a of aggs) {
      if (a.category !== 'work_time' || a.unit !== 'minutes') {
        out.push(a);
        continue;
      }
      const emp = empByPn.get(a.personnelNumber);
      const defaultCostCenter = emp?.costCenter ?? null;
      const groups = emp ? perEmployee.get(emp.id) : undefined;
      if (!groups || groups.size === 0) {
        out.push({ ...a, costCenter: defaultCostCenter });
        continue;
      }
      let remaining = a.value;
      const slices = [...groups.values()].sort((x, y) =>
        `${x.costCenter ?? ''}|${x.costObject ?? ''}`.localeCompare(
          `${y.costCenter ?? ''}|${y.costObject ?? ''}`,
        ),
      );
      for (const slice of slices) {
        const minutes = Math.min(slice.minutes, remaining);
        if (minutes <= 0) continue;
        out.push({ ...a, value: minutes, costCenter: slice.costCenter, costObject: slice.costObject });
        remaining -= minutes;
      }
      if (remaining > 0) {
        out.push({ ...a, value: remaining, costCenter: defaultCostCenter });
      }
    }
    return out;
  }

  /**
   * D-02 (ADR-0023): bewertete Arbeitszeit (Kategorie work_time, Minuten,
   * ohne Retro-Differenzen) je Personalnummer - Ist-Quelle des
   * Jahresarbeitszeitkontos. Gleiche Bewertung wie Lohnexport/Kug-Nachweis.
   */
  async actualWorkMinutesByPersonnelNumber(
    from: string,
    to: string,
  ): Promise<Map<string, number>> {
    const { aggregates } = await this.aggregatePayroll(from, to);
    const byPn = new Map<string, number>();
    for (const aggregate of aggregates) {
      if (aggregate.category !== 'work_time' || aggregate.unit !== 'minutes') continue;
      if (aggregate.retroPeriod !== undefined) continue;
      byPn.set(
        aggregate.personnelNumber,
        (byPn.get(aggregate.personnelNumber) ?? 0) + aggregate.value,
      );
    }
    return byPn;
  }

  private async aggregatePayroll(
    from: string,
    to: string,
    capAll?: Date,
  ): Promise<{ aggregates: PayrollAggregate[]; frozen: PayrollPeriodRow[] }> {
    const ctx = this.tenantContext.require();
    // Ladefenster mit 48-h-Kontext: Schichten, die vor `from` beginnen oder am
    // `to`-Tag ueber Mitternacht laufen, werden vollstaendig geladen; die
    // Zuordnung erfolgt anschliessend je Abrechnungstag (ADR-0018, K-02).
    const PAD_MS = 48 * 60 * 60 * 1000;
    const start = new Date(new Date(`${from}T00:00:00.000Z`).getTime() - PAD_MS);
    const endExclusive = new Date(
      new Date(`${to}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000 + PAD_MS,
    );

    const { emps, stamps, absences, frozen, absencePolicies } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const empRows = await tx.select().from(employees).where(eq(employees.tenantId, ctx.tenantId));
      const periodRows = await tx
        .select()
        .from(payrollPeriods)
        .where(eq(payrollPeriods.tenantId, ctx.tenantId));
      const stampBase = await tx
        .select()
        .from(stampEvents)
        .where(
          and(
            eq(stampEvents.tenantId, ctx.tenantId),
            gte(stampEvents.occurredAt, start),
            lt(stampEvents.occurredAt, endExclusive),
          ),
        )
        .orderBy(asc(stampEvents.employeeId), asc(stampEvents.occurredAt));
      // Korrektur-Abschluss: eine Korrektur ausserhalb des Ladefensters darf
      // ihr Original im Lohnexport nicht wieder wirksam machen (F-01-Basis).
      const closedRows = await closeOverCorrections(
        stampBase,
        stampCorrectorFetcher(tx, ctx.tenantId),
      );
      // F-05: Kappung NACH dem Korrektur-Abschluss - ein nach dem Freeze
      // entstandener Korrektor faellt weg, sein Original bleibt wirksam
      // (der Stand der Periode zum Freeze-Zeitpunkt).
      const cutoffs = frozenCutoffs(periodRows);
      const stampRows = capAll
        ? closedRows.filter((r) => r.createdAt.getTime() <= capAll.getTime())
        : capToFrozen(closedRows, cutoffs);
      const absenceRows = await tx
        .select()
        .from(absenceRequests)
        .where(
          and(eq(absenceRequests.tenantId, ctx.tenantId), eq(absenceRequests.status, 'approved')),
        );
      const policyRows = await tx
        .select()
        .from(absenceTypeConfigs)
        .where(eq(absenceTypeConfigs.tenantId, ctx.tenantId));
      const cappedAbsences = absenceRows.filter((a) => {
        const decidedAt = a.decidedAt ?? a.createdAt;
        if (capAll) return decidedAt.getTime() <= capAll.getTime();
        const clampedFrom = a.fromDate > from ? a.fromDate : from;
        const cutoff = cutoffs.get(clampedFrom.slice(0, 7));
        return !cutoff || decidedAt.getTime() <= cutoff.getTime();
      });
      return {
        emps: empRows,
        stamps: stampRows,
        absences: cappedAbsences,
        frozen: periodRows,
        absencePolicies: mergeAbsencePolicies(policyRows),
      };
    });

    const personnel = new Map(emps.map((e) => [e.id, e.personnelNumber]));

    // Arbeitszeit je Mitarbeitenden: schichtbasiert je ABRECHNUNGSTAG (lokaler
    // Tag des Schichtbeginns in der Einsatzort-Zeitzone, ADR-0016/0018); nur
    // Tage im Zeitraum [from, to] zaehlen - Nachtschichten wandern nicht in den
    // falschen Abrechnungsmonat (K-02). Offene Segmente materialisieren zum
    // Zeitraumende bzw. "jetzt" (das Fruehere), deterministisch fuer Historie.
    const byEmployee = new Map<string, StampEvent[]>();
    for (const row of stamps) {
      const bucket = byEmployee.get(row.employeeId) ?? [];
      bucket.push(toStampEvent(row));
      byEmployee.set(row.employeeId, bucket);
    }
    const rangeEnd = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + PAD_MS);
    const nowTs = new Date();
    const materializeAt = nowTs.getTime() < rangeEnd.getTime() ? nowTs : rangeEnd;
    // C-09: je Bewertungsart getrennt aggregieren - jede Art hat ihre eigene
    // Kategorie und damit ihre eigene Lohnart (+ ggf. Faktor) im Mapping.
    const KIND_CATEGORY = {
      full_work: 'work_time',
      on_call_duty: 'on_call_duty',
      standby: 'standby',
      travel: 'travel',
    } as const satisfies Record<string, PayrollCategory>;
    const workedByEmployeeCategory = new Map<string, number>();
    // ADR-0022 (Regelstand-Kappung): Der Ein-Monats-Lauf einer eingefrorenen
    // Periode loest Regeln "as of frozen_at" auf; mit capAll (Basis/Ziel der
    // Retro-Rechnung) werden Regeln am selben Zeitpunkt gekappt wie die
    // Ereignisse. Mehrmonats-Laeufe loesen live auf (dokumentiert).
    const aggSingleMonth = from.slice(0, 7) === to.slice(0, 7) ? from.slice(0, 7) : null;
    const rulesAsOf =
      capAll ??
      (aggSingleMonth
        ? (frozen.find((p) => p.period === aggSingleMonth && p.status === 'frozen')?.frozenAt ??
          undefined)
        : undefined);
    const activeRuleSets = await this.rules.loadActiveRuleSets(rulesAsOf);
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();
    for (const [employeeId, events] of byEmployee) {
      const tz = (await this.workLocations.resolve(employeeId, from)).timeZone;
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, employeeId, memberships),
        birthDates.get(employeeId) ?? null,
      );
      // K-02 (ADR-0018/ADR-0020): Die Monats-Zuordnung einer Grenzschicht
      // ist konfigurierbar. 'shift_start' zaehlt die ganze Schicht am Tag des
      // Schichtbeginns (Tage im Zeitraum); 'minute_split' verteilt die
      // Minuten an der lokalen Monatsgrenze - dafuer werden auch Randtage
      // ausserhalb des Zeitraums betrachtet und nur die Monatsanteile des
      // Zeitraums uebernommen (Zeitraum = Monatsspanne der Lauf-Grenzen).
      const fromMonth = from.slice(0, 7);
      const toMonth = to.slice(0, 7);
      const days = buildAccountingDays(events, tz, packageFor, materializeAt);
      // ADR-0019: Unaufgeloeste Schichten (Ende unbekannt) werden NICHT
      // exportiert - Lohn zahlt nie auf eine Untergrenze; der Perioden-Freeze
      // (F-03) blockiert solche Perioden zusaetzlich.
      for (const day of days) {
        const params = packageFor(day.date).params;
        const graceMs = params.openShiftGraceMinutes * 60_000;
        for (const shift of day.shifts) {
          if (shiftResolution(shift, materializeAt, graceMs) === 'unresolved') continue;
          const workIntervals = materializeShift(shift, materializeAt, graceMs).workIntervals;
          const key = `${employeeId}|${KIND_CATEGORY[shift.workKind]}`;
          if (params.monthBoundaryAllocation === 'minute_split') {
            for (const part of allocateWorkMinutesByMonth(workIntervals, shift.startAt, tz, 'minute_split')) {
              if (part.month < fromMonth || part.month > toMonth) continue;
              workedByEmployeeCategory.set(key, (workedByEmployeeCategory.get(key) ?? 0) + part.minutes);
            }
          } else {
            if (day.date < from || day.date > to) continue;
            const minutes = totalMinutes(workIntervals);
            if (minutes === 0) continue;
            workedByEmployeeCategory.set(key, (workedByEmployeeCategory.get(key) ?? 0) + minutes);
          }
        }
      }
    }

    // Genehmigte Abwesenheiten je Mitarbeitenden/Kategorie (Arbeitstage im Schnitt
    // mit dem Exportzeitraum). Ohne Standortbezug ohne Feiertagsabzug (Mo–Fr).
    const absenceDays = new Map<string, number>();
    for (const a of absences) {
      const fromDate = a.fromDate > from ? a.fromDate : from;
      const toDate = a.toDate < to ? a.toDate : to;
      if (fromDate > toDate) continue;
      // E-07: unbezahlte Arten (paid=false) erzeugen keine
      // Entgeltfortzahlungs-Zeile im Lohnexport.
      const policy = absencePolicies.get(a.type as Parameters<typeof absencePolicies.get>[0]);
      if (!policy || !policy.paid) continue;
      const days = countWorkingDays(fromDate, toDate, () => false);
      const category = absenceCategoryFor(a.type);
      const key = `${a.employeeId}|${category}`;
      absenceDays.set(key, (absenceDays.get(key) ?? 0) + days);
    }

    const aggregates: PayrollAggregate[] = [];
    for (const [key, minutes] of workedByEmployeeCategory) {
      const [employeeId, category] = key.split('|') as [string, PayrollCategory];
      const pn = personnel.get(employeeId);
      if (pn && minutes > 0) {
        aggregates.push({ personnelNumber: pn, category, value: minutes, unit: 'minutes' });
      }
    }
    for (const [key, days] of absenceDays) {
      const [employeeId, category] = key.split('|') as [string, PayrollCategory];
      const pn = personnel.get(employeeId);
      if (pn && days > 0) {
        aggregates.push({ personnelNumber: pn, category, value: days, unit: 'days' });
      }
    }
    // Stabile Reihenfolge für reproduzierbaren Export.
    aggregates.sort((a, b) =>
      a.personnelNumber === b.personnelNumber
        ? a.category.localeCompare(b.category)
        : a.personnelNumber.localeCompare(b.personnelNumber),
    );
    return { aggregates, frozen };
  }

  /**
   * F-04 (ADR-0020): Differenz je zuvor eingefrorener Periode P =
   * Aggregat(P, created_at <= cutoff(M)) - Aggregat(P, created_at <= prevCutoff),
   * prevCutoff = frozen_at der juengsten eingefrorenen Periode strikt zwischen
   * P und M (sonst frozen_at von P). Zustandslos: eine Differenz erscheint im
   * ersten danach abgeschlossenen (bzw. laufenden) Monat und ist mit dessen
   * Freeze abgesiegelt - der Ursprungsmonat bleibt unangetastet.
   */
  private async retroAggregates(
    month: string,
    periods: readonly PayrollPeriodRow[],
    cutoffM: Date,
  ): Promise<PayrollAggregate[]> {
    const frozenBefore = periods
      .filter((p): p is PayrollPeriodRow & { frozenAt: Date } =>
        Boolean(p.status === 'frozen' && p.frozenAt && p.period < month),
      )
      .sort((a, b) => a.period.localeCompare(b.period));

    const result: PayrollAggregate[] = [];
    for (const p of frozenBefore) {
      const between = frozenBefore.filter((x) => x.period > p.period);
      const prevCutoff = between.reduce(
        (max, x) => (x.frozenAt.getTime() > max.getTime() ? x.frozenAt : max),
        p.frozenAt,
      );
      if (cutoffM.getTime() <= prevCutoff.getTime()) continue;
      if (!(await this.hasChangesInWindow(p.period, prevCutoff, cutoffM))) continue;

      const pFrom = periodStart(p.period);
      const pTo = addIsoDays(periodEndExclusive(p.period), -1);
      const target = (await this.aggregatePayroll(pFrom, pTo, cutoffM)).aggregates;
      const base = (await this.aggregatePayroll(pFrom, pTo, prevCutoff)).aggregates;

      const deltas = new Map<string, PayrollAggregate>();
      for (const a of target) {
        deltas.set(`${a.personnelNumber}|${a.category}|${a.unit}`, {
          ...a,
          retroPeriod: p.period,
        });
      }
      for (const b of base) {
        const key = `${b.personnelNumber}|${b.category}|${b.unit}`;
        const existing = deltas.get(key);
        if (existing) {
          existing.value -= b.value;
        } else {
          deltas.set(key, { ...b, value: -b.value, retroPeriod: p.period });
        }
      }
      for (const delta of deltas.values()) {
        if (delta.value !== 0) result.push(delta);
      }
    }
    return result.sort((a, b) =>
      a.personnelNumber === b.personnelNumber
        ? a.category.localeCompare(b.category)
        : a.personnelNumber.localeCompare(b.personnelNumber),
    );
  }

  /** Gab es im Kappungsfenster (prevCutoff, cutoffM] Aenderungen an der Periode? */
  private async hasChangesInWindow(
    period: string,
    prevCutoff: Date,
    cutoffM: Date,
  ): Promise<boolean> {
    const ctx = this.tenantContext.require();
    const from = periodStart(period);
    const endExclusive = periodEndExclusive(period);
    const start = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${endExclusive}T00:00:00.000Z`);
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const changedStamps = await tx
        .select({ id: stampEvents.id })
        .from(stampEvents)
        .where(
          and(
            eq(stampEvents.tenantId, ctx.tenantId),
            gte(stampEvents.occurredAt, start),
            lt(stampEvents.occurredAt, end),
            sql`${stampEvents.createdAt} > ${prevCutoff}`,
            sql`${stampEvents.createdAt} <= ${cutoffM}`,
          ),
        )
        .limit(1);
      if (changedStamps.length > 0) return true;
      const changedAbsences = await tx
        .select({ id: absenceRequests.id })
        .from(absenceRequests)
        .where(
          and(
            eq(absenceRequests.tenantId, ctx.tenantId),
            eq(absenceRequests.status, 'approved'),
            lt(absenceRequests.fromDate, endExclusive),
            gte(absenceRequests.toDate, from),
            sql`coalesce(${absenceRequests.decidedAt}, ${absenceRequests.createdAt}) > ${prevCutoff}`,
            sql`coalesce(${absenceRequests.decidedAt}, ${absenceRequests.createdAt}) <= ${cutoffM}`,
          ),
        )
        .limit(1);
      if (changedAbsences.length > 0) return true;
      // ADR-0022: Auch Regelsatz-Anlagen/-Deaktivierungen im Kappungsfenster
      // sind Aenderungen gegenueber dem eingefrorenen Stand, wenn ihre
      // Gueltigkeit die Periode beruehrt.
      const changedRuleSets = await tx
        .select({ id: ruleSets.id })
        .from(ruleSets)
        .where(
          and(
            eq(ruleSets.tenantId, ctx.tenantId),
            lt(ruleSets.validFrom, endExclusive),
            or(isNull(ruleSets.validTo), gte(ruleSets.validTo, from)),
            or(
              and(
                sql`${ruleSets.createdAt} > ${prevCutoff}`,
                sql`${ruleSets.createdAt} <= ${cutoffM}`,
              ),
              and(
                sql`${ruleSets.deactivatedAt} > ${prevCutoff}`,
                sql`${ruleSets.deactivatedAt} <= ${cutoffM}`,
              ),
            ),
          ),
        )
        .limit(1);
      return changedRuleSets.length > 0;
    });
  }

  /** Ein protokollierter Export inkl. aufbewahrtem Inhalt (F-05). */
  async getJob(id: string): Promise<ExportJobRow | null> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(exportJobs)
        .where(and(eq(exportJobs.tenantId, ctx.tenantId), eq(exportJobs.id, id)));
    });
    return rows[0] ?? null;
  }

  /** Listet die protokollierten Exporte des Mandanten (ohne Inhalt). */
  async list(): Promise<ExportJobRow[]> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(exportJobs)
        .where(eq(exportJobs.tenantId, ctx.tenantId))
        .orderBy(asc(exportJobs.createdAt));
    });
  }
}
