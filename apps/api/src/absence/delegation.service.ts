import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, isNull, lte, gte, sql } from 'drizzle-orm';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import { type ApproverDelegationRow, approverDelegations } from '../db/schema';
import { DB, type Database } from '../db/tokens';

/**
 * E-09: Vertretungsregelung fuer Genehmiger. Eine Delegation ist zeitlich
 * begrenzt, widerrufbar und wird auditiert; Entscheidungen der Vertretung
 * tragen den Vertretungsbezug im AuditEvent (siehe AbsenceService.decide).
 */
@Injectable()
export class DelegationService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
  ) {}

  /** Delegation anlegen - Delegierender ist immer der angemeldete Genehmiger. */
  async create(input: {
    delegateId: string;
    validFrom: string;
    validTo: string;
  }): Promise<ApproverDelegationRow> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .insert(approverDelegations)
        .values({
          tenantId: ctx.tenantId,
          approverId: ctx.userId,
          delegateId: input.delegateId,
          validFrom: input.validFrom,
          validTo: input.validTo,
        })
        .returning();
    });
    const row = rows[0];
    if (!row) throw new Error('Delegation konnte nicht angelegt werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'absence.delegation_set',
      actorId: ctx.userId,
      subjectType: 'approver_delegation',
      subjectId: row.id,
      payload: { delegateId: input.delegateId, validFrom: input.validFrom, validTo: input.validTo },
    });
    return row;
  }

  async list(): Promise<ApproverDelegationRow[]> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(approverDelegations)
        .where(eq(approverDelegations.tenantId, ctx.tenantId))
        .orderBy(desc(approverDelegations.createdAt));
    });
  }

  /** Widerruf (kein Loeschen - der Vorgang bleibt nachvollziehbar). */
  async revoke(id: string): Promise<ApproverDelegationRow> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .update(approverDelegations)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(approverDelegations.tenantId, ctx.tenantId),
            eq(approverDelegations.id, id),
            isNull(approverDelegations.revokedAt),
          ),
        )
        .returning();
    });
    const row = rows[0];
    if (!row) throw new NotFoundException('Aktive Delegation nicht gefunden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'absence.delegation_revoked',
      actorId: ctx.userId,
      subjectType: 'approver_delegation',
      subjectId: row.id,
      payload: { delegateId: row.delegateId },
    });
    return row;
  }

  /**
   * Aktive Delegation an `delegateId` zum Zeitpunkt `at` - liefert den
   * vertretenen Genehmiger oder null. Grundlage fuer decide()-Autorisierung.
   */
  async activeDelegationFor(delegateId: string, at: Date): Promise<string | null> {
    const ctx = this.tenantContext.require();
    const day = at.toISOString().slice(0, 10);
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(approverDelegations)
        .where(
          and(
            eq(approverDelegations.tenantId, ctx.tenantId),
            eq(approverDelegations.delegateId, delegateId),
            lte(approverDelegations.validFrom, day),
            gte(approverDelegations.validTo, day),
            isNull(approverDelegations.revokedAt),
          ),
        )
        .orderBy(desc(approverDelegations.createdAt));
    });
    return rows[0]?.approverId ?? null;
  }
}
