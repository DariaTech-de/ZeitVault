import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm';
import {
  type StampEvent,
  foldShifts,
  localDateOf,
  shiftAccountingDay,
  shiftResolution,
  trimLeadingWindowCut,
} from '@zeitvault/domain';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import {
  type PayrollPeriodRow,
  type StampEventRow,
  absenceRequests,
  employees,
  payrollPeriods,
  stampCorrectionRequests,
  stampEvents,
} from '../db/schema';
import { DB, type Database } from '../db/tokens';
import { RuleResolutionService } from '../rules/rule-resolution.service';
import { closeOverCorrections, stampCorrectorFetcher } from '../stamping/event-window';
import { WorkLocationService } from '../work-location/work-location.service';

/**
 * Abrechnungsperiode mit Freigabekette (F-03, ADR-0020):
 * open -> employee_approved -> manager_approved -> frozen. Jede Stufe
 * protokolliert Akteur/Zeitpunkt und schreibt ein AuditEvent; Stufen sind
 * nicht ueberspringbar, eine eingefrorene Periode wird nie wieder geoeffnet
 * (DB-Trigger, Migration 0029). Der Freeze validiert:
 * - unaufgeloeste Schichten blockieren IMMER (ADR-0019: Lohn zahlt nie auf
 *   eine Untergrenze; die Aufloesung trifft ein Mensch);
 * - offene Anpassungs-/Abwesenheitsantraege blockieren ODER erfordern eine
 *   dokumentierte Entscheidung der freigebenden Person (E-09; persistiert an
 *   der Periode und im Audit-Ledger).
 */

const PAD_MS = 48 * 60 * 60 * 1000;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function toStampEvent(row: StampEventRow): StampEvent {
  return {
    id: row.id,
    kind: row.kind,
    at: row.occurredAt,
    workKind: row.workKind,
    correctsId: row.correctsEventId,
    viaCorrection: row.correctsEventId !== null || row.correctionReason !== null,
  };
}

/** Erster Kalendertag der Periode (YYYY-MM -> YYYY-MM-01). */
export function periodStart(period: string): string {
  return `${period}-01`;
}

/** Erster Kalendertag der FOLGE-Periode (exklusives Ende). */
export function periodEndExclusive(period: string): string {
  const [y, m] = period.split('-').map(Number);
  const next = m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, '0')}`;
  return `${next}-01`;
}

@Injectable()
export class PeriodService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
    private readonly workLocations: WorkLocationService,
    private readonly rules: RuleResolutionService,
  ) {}

  private assertPeriodFormat(period: string): void {
    if (!PERIOD_RE.test(period)) {
      throw new ConflictException(`Ungueltige Periode '${period}' (erwartet YYYY-MM).`);
    }
  }

  private tx<T>(
    fn: (tx: Parameters<Parameters<Database['transaction']>[0]>[0], tenantId: string) => Promise<T>,
  ): Promise<T> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return fn(tx, ctx.tenantId);
    });
  }

  async list(): Promise<PayrollPeriodRow[]> {
    return this.tx(async (tx, tenantId) =>
      tx
        .select()
        .from(payrollPeriods)
        .where(eq(payrollPeriods.tenantId, tenantId))
        .orderBy(asc(payrollPeriods.period)),
    );
  }

  async get(period: string): Promise<PayrollPeriodRow | null> {
    this.assertPeriodFormat(period);
    const rows = await this.tx(async (tx, tenantId) =>
      tx
        .select()
        .from(payrollPeriods)
        .where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.period, period))),
    );
    return rows[0] ?? null;
  }

  /** Alle eingefrorenen Perioden des Mandanten (YYYY-MM), aufsteigend. */
  async frozenPeriods(): Promise<PayrollPeriodRow[]> {
    const rows = await this.list();
    return rows.filter((r) => r.status === 'frozen');
  }

  /** Stufe 1 der Freigabekette (Mitarbeiter-Sammelfreigabe der Periode). */
  async approveEmployee(period: string): Promise<PayrollPeriodRow> {
    this.assertPeriodFormat(period);
    const ctx = this.tenantContext.require();
    const row = await this.tx(async (tx, tenantId) => {
      const existing = await tx
        .select()
        .from(payrollPeriods)
        .where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.period, period)));
      const current = existing[0];
      if (current && current.status !== 'open') {
        throw new ConflictException(
          `Periode ${period} ist bereits im Status '${current.status}' (Freigabekette, F-03).`,
        );
      }
      const values = {
        status: 'employee_approved' as const,
        employeeApprovedAt: new Date(),
        employeeApprovedBy: ctx.userId,
      };
      if (current) {
        const updated = await tx
          .update(payrollPeriods)
          .set(values)
          .where(eq(payrollPeriods.id, current.id))
          .returning();
        return updated[0];
      }
      const inserted = await tx
        .insert(payrollPeriods)
        .values({ tenantId, period, ...values })
        .returning();
      return inserted[0];
    });
    if (!row) throw new Error('Periode konnte nicht freigegeben werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'period.approve_employee',
      actorId: ctx.userId,
      subjectType: 'payroll_period',
      subjectId: row.id,
      payload: { period },
    });
    return row;
  }

  /** Stufe 2 der Freigabekette (Fuehrungskraft). */
  async approveManager(period: string): Promise<PayrollPeriodRow> {
    this.assertPeriodFormat(period);
    const ctx = this.tenantContext.require();
    const row = await this.tx(async (tx, tenantId) => {
      const existing = await tx
        .select()
        .from(payrollPeriods)
        .where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.period, period)));
      const current = existing[0];
      if (!current || current.status !== 'employee_approved') {
        throw new ConflictException(
          `Periode ${period}: Fuehrungskraft-Freigabe erfordert die Mitarbeiter-Freigabe zuerst (Freigabekette, F-03).`,
        );
      }
      const updated = await tx
        .update(payrollPeriods)
        .set({
          status: 'manager_approved',
          managerApprovedAt: new Date(),
          managerApprovedBy: ctx.userId,
        })
        .where(eq(payrollPeriods.id, current.id))
        .returning();
      return updated[0];
    });
    if (!row) throw new Error('Periode konnte nicht freigegeben werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'period.approve_manager',
      actorId: ctx.userId,
      subjectType: 'payroll_period',
      subjectId: row.id,
      payload: { period },
    });
    return row;
  }

  /**
   * Stufe 3: HR/Payroll friert die Periode ein (harter Cut-off). Blockiert
   * bei unaufgeloesten Schichten in der Periode (ADR-0019/ADR-0020) - die
   * Aufloesung trifft ein Mensch ueber den Anpassungsantrag, nie der Freeze.
   */
  async freeze(period: string, openItemsDecision?: string): Promise<PayrollPeriodRow> {
    this.assertPeriodFormat(period);
    const ctx = this.tenantContext.require();

    const unresolved = await this.unresolvedEmployees(period);
    if (unresolved.length > 0) {
      throw new ConflictException(
        `Periode ${period} kann nicht eingefroren werden: unaufgeloeste Schichten (Ende unbekannt) bei ` +
          `${unresolved.join(', ')}. Aufloesung per Anpassungsantrag erforderlich (ADR-0019).`,
      );
    }
    // E-09: offene Antraege blockieren den Cut-off ODER erzwingen eine
    // dokumentierte Entscheidung der freigebenden Person (persistiert an der
    // Periode + im Audit-Ledger). Unaufgeloeste Schichten sind davon bewusst
    // ausgenommen - sie blockieren IMMER (oben).
    const openItems = await this.openItems(period);
    if (openItems.total > 0 && !openItemsDecision) {
      throw new ConflictException(
        `Periode ${period} kann nicht eingefroren werden: ${openItems.total} offene ` +
          `Antraege beruehren den Zeitraum (${openItems.corrections} Anpassung, ` +
          `${openItems.absences} Abwesenheit). Entscheiden Sie die Antraege oder frieren ` +
          'Sie mit einer dokumentierten Entscheidung (openItemsDecision) ein (E-09).',
      );
    }
    const row = await this.tx(async (tx, tenantId) => {
      const existing = await tx
        .select()
        .from(payrollPeriods)
        .where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.period, period)));
      const current = existing[0];
      if (!current || current.status !== 'manager_approved') {
        throw new ConflictException(
          `Periode ${period}: Freeze erfordert die vollstaendige Freigabekette MA -> FK -> HR (F-03).`,
        );
      }
      const updated = await tx
        .update(payrollPeriods)
        .set({
          status: 'frozen',
          frozenAt: new Date(),
          frozenBy: ctx.userId,
          openItemsDecision: openItemsDecision ?? null,
        })
        .where(eq(payrollPeriods.id, current.id))
        .returning();
      return updated[0];
    });
    if (!row) throw new Error('Periode konnte nicht eingefroren werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'period.freeze',
      actorId: ctx.userId,
      subjectType: 'payroll_period',
      subjectId: row.id,
      payload: {
        period,
        ...(openItemsDecision
          ? {
              openItemsDecision,
              openCorrectionRequests: openItems.corrections,
              openAbsenceRequests: openItems.absences,
            }
          : {}),
      },
    });
    return row;
  }

  /** Offene Antraege, die die Periode beruehren (E-09-Kopplung an den Cut-off). */
  private async openItems(
    period: string,
  ): Promise<{ corrections: number; absences: number; total: number }> {
    const from = periodStart(period);
    const endExclusive = periodEndExclusive(period);
    const start = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${endExclusive}T00:00:00.000Z`);
    const { corrections, absences } = await this.tx(async (tx, tenantId) => {
      const corr = await tx
        .select({ id: stampCorrectionRequests.id })
        .from(stampCorrectionRequests)
        .where(
          and(
            eq(stampCorrectionRequests.tenantId, tenantId),
            eq(stampCorrectionRequests.status, 'requested'),
            gte(stampCorrectionRequests.proposedOccurredAt, start),
            lt(stampCorrectionRequests.proposedOccurredAt, end),
          ),
        );
      const abs = await tx
        .select({ id: absenceRequests.id })
        .from(absenceRequests)
        .where(
          and(
            eq(absenceRequests.tenantId, tenantId),
            eq(absenceRequests.status, 'requested'),
            lt(absenceRequests.fromDate, endExclusive),
            gte(absenceRequests.toDate, from),
          ),
        );
      return { corrections: corr.length, absences: abs.length };
    });
    return { corrections, absences, total: corrections + absences };
  }

  /** Personalnummern mit unaufgeloesten Schichten, deren Abrechnungstag in der Periode liegt. */
  private async unresolvedEmployees(period: string): Promise<string[]> {
    const from = periodStart(period);
    const endExclusive = periodEndExclusive(period);
    const start = new Date(new Date(`${from}T00:00:00.000Z`).getTime() - PAD_MS);
    const end = new Date(new Date(`${endExclusive}T00:00:00.000Z`).getTime() + PAD_MS);

    const { emps, stamps } = await this.tx(async (tx, tenantId) => {
      const empRows = await tx.select().from(employees).where(eq(employees.tenantId, tenantId));
      const base = await tx
        .select()
        .from(stampEvents)
        .where(
          and(
            eq(stampEvents.tenantId, tenantId),
            gte(stampEvents.occurredAt, start),
            lt(stampEvents.occurredAt, end),
          ),
        )
        .orderBy(asc(stampEvents.employeeId), asc(stampEvents.occurredAt));
      const rows = await closeOverCorrections(base, stampCorrectorFetcher(tx, tenantId));
      return { emps: empRows, stamps: rows };
    });

    const byEmployee = new Map<string, StampEventRow[]>();
    for (const row of stamps) {
      const bucket = byEmployee.get(row.employeeId) ?? [];
      bucket.push(row);
      byEmployee.set(row.employeeId, bucket);
    }
    const personnel = new Map(emps.map((e) => [e.id, e.personnelNumber]));
    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();
    const now = new Date();
    const affected: string[] = [];
    for (const [employeeId, rows] of byEmployee) {
      const tz = (await this.workLocations.resolve(employeeId, from)).timeZone;
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, employeeId, memberships),
        birthDates.get(employeeId) ?? null,
      );
      const shifts = foldShifts(trimLeadingWindowCut(rows.map(toStampEvent)));
      for (const shift of shifts) {
        const day = shiftAccountingDay(shift, tz);
        if (day < from || day >= endExclusive) continue;
        const graceMs = packageFor(day).params.openShiftGraceMinutes * 60_000;
        if (shiftResolution(shift, now, graceMs) === 'unresolved') {
          affected.push(personnel.get(employeeId) ?? employeeId);
          break;
        }
      }
    }
    return affected.sort();
  }

  /**
   * Lokaler Abrechnungsmonat eines Stempel-Zeitpunkts (fuer die fachliche
   * Freeze-Pruefung im Stempelpfad; die harte DB-Schranke prueft die
   * UTC-Grenze, Migration 0029).
   */
  monthOf(occurredAt: Date, timeZone: string): string {
    return localDateOf(occurredAt, timeZone).slice(0, 7);
  }
}
