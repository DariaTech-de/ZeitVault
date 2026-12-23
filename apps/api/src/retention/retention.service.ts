import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import {
  type DataCategory,
  type RetentionClass,
  deletionDueDate,
  isDeletionDue,
  pseudonymize,
  resolveRetentionForCategories,
} from '@zeitvault/domain';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import {
  type EmployeeRow,
  absenceRequests,
  accountTransactions,
  employeeGroupMembers,
  employeeVacationProfiles,
  employeeWorkLocations,
  employees,
  notifications,
  stampCorrectionRequests,
  stampEvents,
  vacationNotices,
} from '../db/schema';
import { DB, type Database } from '../db/tokens';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface RetentionDueEntry {
  employeeId: string;
  status: string;
  deletionDueDate: string | null;
  retentionClass: string | null;
}

@Injectable()
export class RetentionService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
  ) {}

  /**
   * Sperrt einen Mitarbeitenden (Austritt/Löschanfrage) und setzt das Löschdatum
   * gemäß Aufbewahrungsklasse. KEINE harte Löschung (Kern-Invariante 4).
   */
  async block(
    employeeId: string,
    retentionClass: RetentionClass,
    reason?: string,
    dataCategories?: readonly DataCategory[],
  ): Promise<EmployeeRow> {
    const ctx = this.tenantContext.require();
    // G-03: Sind Datenarten angegeben, bestimmt die LAENGSTE zutreffende
    // Frist Klasse und Loeschdatum (Policy pro Datenart).
    if (dataCategories && dataCategories.length > 0) {
      const resolved = resolveRetentionForCategories(todayIso(), dataCategories);
      retentionClass = resolved.retentionClass;
    }
    const due = deletionDueDate(todayIso(), retentionClass);
    const row = await this.update(employeeId, {
      status: 'blocked',
      blockedAt: new Date(),
      deletionDueDate: due,
      retentionClass,
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'retention.block',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: employeeId,
      payload: {
        retentionClass,
        deletionDueDate: due,
        ...(dataCategories?.length ? { dataCategories: dataCategories.join(',') } : {}),
        ...(reason ? { reason } : {}),
      },
    });
    return row;
  }

  /**
   * H-04: Art.-15-Auskunftsexport je Betroffenem "auf Knopfdruck" - alle
   * personenbezogenen Datenarten des Mitarbeitenden als ein Dokument. Der
   * lesende Zugriff auf personenbezogene Daten wird protokolliert
   * (AuditEvent gdpr.export; CLAUDE.md Abschnitt 7).
   */
  async gdprExport(employeeId: string): Promise<{
    exportedAt: string;
    employee: EmployeeRow;
    records: Record<string, unknown[]>;
  }> {
    const ctx = this.tenantContext.require();
    const result = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const empRows = await tx
        .select()
        .from(employees)
        .where(and(eq(employees.tenantId, ctx.tenantId), eq(employees.id, employeeId)));
      const employee = empRows[0];
      if (!employee) throw new NotFoundException('Mitarbeitender nicht gefunden.');
      const byEmployee = { tenant: ctx.tenantId, id: employeeId };
      void byEmployee;
      const [stamps, absences, accounts, profiles, notices, corrections, locations, groups, notes] =
        await Promise.all([
          tx.select().from(stampEvents).where(and(eq(stampEvents.tenantId, ctx.tenantId), eq(stampEvents.employeeId, employeeId))),
          tx.select().from(absenceRequests).where(and(eq(absenceRequests.tenantId, ctx.tenantId), eq(absenceRequests.employeeId, employeeId))),
          tx.select().from(accountTransactions).where(and(eq(accountTransactions.tenantId, ctx.tenantId), eq(accountTransactions.employeeId, employeeId))),
          tx.select().from(employeeVacationProfiles).where(and(eq(employeeVacationProfiles.tenantId, ctx.tenantId), eq(employeeVacationProfiles.employeeId, employeeId))),
          tx.select().from(vacationNotices).where(and(eq(vacationNotices.tenantId, ctx.tenantId), eq(vacationNotices.employeeId, employeeId))),
          tx.select().from(stampCorrectionRequests).where(and(eq(stampCorrectionRequests.tenantId, ctx.tenantId), eq(stampCorrectionRequests.employeeId, employeeId))),
          tx.select().from(employeeWorkLocations).where(and(eq(employeeWorkLocations.tenantId, ctx.tenantId), eq(employeeWorkLocations.employeeId, employeeId))),
          tx.select().from(employeeGroupMembers).where(and(eq(employeeGroupMembers.tenantId, ctx.tenantId), eq(employeeGroupMembers.employeeId, employeeId))),
          tx.select().from(notifications).where(and(eq(notifications.tenantId, ctx.tenantId), eq(notifications.employeeId, employeeId))),
        ]);
      return {
        exportedAt: new Date().toISOString(),
        employee,
        records: {
          stampEvents: stamps,
          absenceRequests: absences,
          accountTransactions: accounts,
          vacationProfiles: profiles,
          vacationNotices: notices,
          correctionRequests: corrections,
          workLocationAssignments: locations,
          groupMemberships: groups,
          notifications: notes,
        } as Record<string, unknown[]>,
      };
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'gdpr.export',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: employeeId,
      payload: {
        recordCounts: Object.fromEntries(
          Object.entries(result.records).map(([k, v]) => [k, v.length]),
        ) as Record<string, number>,
      },
    });
    return result;
  }

  /**
   * Pseudonymisiert die personenbezogenen Stammdaten. Der technische Bezug
   * (employee_id) bleibt erhalten, damit revisionssichere Zeit-/Audit-Daten
   * konsistent referenziert werden, ohne die Person zu identifizieren.
   */
  async anonymize(employeeId: string): Promise<EmployeeRow> {
    const ctx = this.tenantContext.require();
    const pseudonym = pseudonymize(employeeId);
    const row = await this.update(employeeId, {
      status: 'anonymized',
      anonymizedAt: new Date(),
      displayName: pseudonym.displayName,
      personnelNumber: pseudonym.personnelNumber,
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'retention.anonymize',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: employeeId,
      payload: { status: 'anonymized' },
    });
    return row;
  }

  /** Mitarbeitende, deren Aufbewahrungsfrist abgelaufen ist (löschfähig). */
  async dueForDeletion(): Promise<RetentionDueEntry[]> {
    const ctx = this.tenantContext.require();
    const now = todayIso();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(employees)
        .where(and(eq(employees.tenantId, ctx.tenantId), lte(employees.deletionDueDate, now)))
        .orderBy(asc(employees.deletionDueDate));
    });
    return rows
      .filter((r) => r.deletionDueDate && isDeletionDue(now, r.deletionDueDate))
      .map((r) => ({
        employeeId: r.id,
        status: r.status,
        deletionDueDate: r.deletionDueDate,
        retentionClass: r.retentionClass,
      }));
  }

  private async update(
    employeeId: string,
    values: Partial<typeof employees.$inferInsert>,
  ): Promise<EmployeeRow> {
    const ctx = this.tenantContext.require();
    const row = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const updated = await tx
        .update(employees)
        .set(values)
        .where(and(eq(employees.tenantId, ctx.tenantId), eq(employees.id, employeeId)))
        .returning();
      return updated[0];
    });
    if (!row) {
      throw new NotFoundException('Mitarbeitende:r nicht gefunden.');
    }
    return row;
  }
}
