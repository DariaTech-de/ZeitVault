import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import {
  type StampEvent,
  foldShifts,
  shiftAccountingDay,
  shiftResolution,
  trimLeadingWindowCut,
} from '@zeitvault/domain';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import {
  type StampEventRow,
  absenceRequests,
  employees,
  notifications,
  stampEvents,
} from '../db/schema';
import { DB, type Database } from '../db/tokens';
import { RuleResolutionService } from '../rules/rule-resolution.service';
import { WorkLocationService } from '../work-location/work-location.service';

const DAY_MS = 24 * 60 * 60 * 1000;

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

export interface EscalationResult {
  /** NEU eskalierte offene Antraege (bereits gemeldete zaehlen nicht erneut). */
  pendingAbsences: number;
  /** NEU eskalierte unaufgeloeste Schichten (ADR-0019). */
  unresolvedShifts: number;
}

/**
 * E-09: Eskalationslauf fuer offene Posten. Offene Abwesenheitsantraege
 * aelter als N Tage und unaufgeloeste Schichten aelter als N Tage (und
 * jenseits der Kulanzfrist, ADR-0019) erzeugen je Vorgang genau EINE
 * FK-Inbox-Warnung (Dedupe ueber notifications.subject_id); der Lauf wird
 * auditiert. Kein stilles Aufloesen - eskaliert wird an Menschen.
 */
@Injectable()
export class EscalationService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
    private readonly workLocations: WorkLocationService,
    private readonly rules: RuleResolutionService,
  ) {}

  async run(input: { olderThanDays: number }, now: Date = new Date()): Promise<EscalationResult> {
    const ctx = this.tenantContext.require();
    const cutoff = new Date(now.getTime() - input.olderThanDays * DAY_MS);

    const { pending, stamps, names, existing } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const pending = await tx
        .select()
        .from(absenceRequests)
        .where(
          and(
            eq(absenceRequests.tenantId, ctx.tenantId),
            eq(absenceRequests.status, 'requested'),
            lt(absenceRequests.createdAt, cutoff),
          ),
        );
      const stamps = await tx
        .select()
        .from(stampEvents)
        .where(eq(stampEvents.tenantId, ctx.tenantId))
        .orderBy(asc(stampEvents.employeeId), asc(stampEvents.occurredAt));
      const emps = await tx
        .select()
        .from(employees)
        .where(eq(employees.tenantId, ctx.tenantId));
      const sent = await tx
        .select()
        .from(notifications)
        .where(eq(notifications.tenantId, ctx.tenantId));
      return {
        pending,
        stamps,
        names: new Map(emps.map((e) => [e.id, e.displayName])),
        existing: new Set(sent.map((n) => `${n.code}|${n.subjectId ?? ''}`)),
      };
    });

    type Pending = { employeeId: string; code: string; subjectId: string; message: string };
    const toNotify: Pending[] = [];

    // 1) Offene Antraege aelter als N Tage.
    for (const req of pending) {
      const key = `ABSENCE_PENDING_ESCALATION|${req.id}`;
      if (existing.has(key)) continue;
      const name = names.get(req.employeeId) ?? req.employeeId;
      toNotify.push({
        employeeId: req.employeeId,
        code: 'ABSENCE_PENDING_ESCALATION',
        subjectId: req.id,
        message:
          `Offener Abwesenheitsantrag von ${name} (${req.type}, ${req.fromDate} bis ` +
          `${req.toDate}) wartet seit mehr als ${input.olderThanDays} Tagen auf Entscheidung.`,
      });
    }

    // 2) Unaufgeloeste Schichten (ADR-0019): aelter als Kulanzfrist UND N Tage.
    const byEmployee = new Map<string, StampEventRow[]>();
    for (const row of stamps) {
      const bucket = byEmployee.get(row.employeeId) ?? [];
      bucket.push(row);
      byEmployee.set(row.employeeId, bucket);
    }
    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();
    for (const [employeeId, empRows] of byEmployee) {
      const name = names.get(employeeId);
      if (!name) continue;
      const resolved = await this.workLocations.resolve(
        employeeId,
        now.toISOString().slice(0, 10),
      );
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, employeeId, memberships),
        birthDates.get(employeeId) ?? null,
      );
      const shifts = foldShifts(trimLeadingWindowCut(empRows.map(toStampEvent)));
      for (const shift of shifts) {
        if (shift.startAt.getTime() >= cutoff.getTime()) continue;
        const day = shiftAccountingDay(shift, resolved.timeZone);
        const graceMs = packageFor(day).params.openShiftGraceMinutes * 60_000;
        if (shiftResolution(shift, now, graceMs) !== 'unresolved') continue;
        const subjectId = `${employeeId}|${day}`;
        const key = `SHIFT_UNRESOLVED_ESCALATION|${subjectId}`;
        if (existing.has(key)) continue;
        existing.add(key);
        toNotify.push({
          employeeId,
          code: 'SHIFT_UNRESOLVED_ESCALATION',
          subjectId,
          message:
            `Unaufgeloeste Schicht von ${name} am ${day}: kein Arbeitsende erfasst ` +
            `und Kulanzfrist abgelaufen (ADR-0019). Bitte klaeren und nacherfassen lassen.`,
        });
      }
    }

    if (toNotify.length > 0) {
      await this.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
        await tx.insert(notifications).values(
          toNotify.map((n) => ({
            tenantId: ctx.tenantId,
            audience: 'manager',
            employeeId: n.employeeId,
            code: n.code,
            severity: 'warning',
            message: n.message,
            subjectId: n.subjectId,
          })),
        );
      });
    }
    const pendingAbsences = toNotify.filter((n) => n.code === 'ABSENCE_PENDING_ESCALATION').length;
    const unresolvedShifts = toNotify.filter((n) => n.code === 'SHIFT_UNRESOLVED_ESCALATION').length;
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'escalation.run',
      actorId: ctx.userId,
      subjectType: 'escalation',
      subjectId: now.toISOString().slice(0, 10),
      payload: { olderThanDays: input.olderThanDays, pendingAbsences, unresolvedShifts },
    });
    return { pendingAbsences, unresolvedShifts };
  }
}
