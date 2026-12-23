import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  type AbsenceTypePolicy,
  DEFAULT_ABSENCE_TYPE_POLICIES,
  EXTENDED_ABSENCE_TYPES,
  type ExtendedAbsenceType,
} from '@zeitvault/domain';
import type { AbsenceTypeConfigInput } from '@zeitvault/types';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import { type AbsenceTypeConfigRow, absenceTypeConfigs } from '../db/schema';
import { DB, type Database } from '../db/tokens';

/** Wirksame Policy einer Abwesenheitsart (Default oder Mandanten-Override). */
export interface EffectiveAbsenceTypePolicy extends AbsenceTypePolicy {
  type: ExtendedAbsenceType;
  source: 'default' | 'tenant';
}

/**
 * E-07: Flags je Abwesenheitsart (`reduces_vacation`/`paid`/`sv_relevant`).
 * Defaults bilden die gesetzliche Grundmechanik ab (dokumentiert in
 * packages/domain/src/absence/type-policy.ts, ersetzt keine Rechtsberatung);
 * Mandanten-Overrides sind persistiert und auditiert (lohnrelevante
 * Konfiguration, Kern-Invariante 2).
 */
@Injectable()
export class AbsencePolicyService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
  ) {}

  private async rows(): Promise<AbsenceTypeConfigRow[]> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(absenceTypeConfigs)
        .where(eq(absenceTypeConfigs.tenantId, ctx.tenantId))
        .orderBy(asc(absenceTypeConfigs.type));
    });
  }

  /** Alle Arten mit wirksamer Policy (Default, sofern kein Override). */
  async list(): Promise<EffectiveAbsenceTypePolicy[]> {
    const overrides = new Map((await this.rows()).map((r) => [r.type, r]));
    return EXTENDED_ABSENCE_TYPES.map((type) => {
      const row = overrides.get(type);
      if (row) {
        return {
          type,
          reducesVacation: row.reducesVacation,
          paid: row.paid,
          svRelevant: row.svRelevant,
          source: 'tenant' as const,
        };
      }
      return { type, ...DEFAULT_ABSENCE_TYPE_POLICIES[type], source: 'default' as const };
    });
  }

  /** Wirksame Policies als Map (fuer Export/Urlaubsrechnung). */
  async effectivePolicies(): Promise<Map<ExtendedAbsenceType, AbsenceTypePolicy>> {
    return new Map((await this.list()).map((p) => [p.type, p]));
  }

  /** Setzt den Mandanten-Override einer Art (Upsert; auditiert). */
  async set(input: AbsenceTypeConfigInput): Promise<EffectiveAbsenceTypePolicy> {
    const ctx = this.tenantContext.require();
    const row = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const values = {
        tenantId: ctx.tenantId,
        type: input.type,
        reducesVacation: input.reducesVacation,
        paid: input.paid,
        svRelevant: input.svRelevant,
        updatedAt: new Date(),
      };
      const upserted = await tx
        .insert(absenceTypeConfigs)
        .values(values)
        .onConflictDoUpdate({
          target: [absenceTypeConfigs.tenantId, absenceTypeConfigs.type],
          set: values,
        })
        .returning();
      return upserted[0];
    });
    if (!row) throw new Error('Abwesenheitsart-Konfiguration konnte nicht gespeichert werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'absence_type.configure',
      actorId: ctx.userId,
      subjectType: 'absence_type_config',
      subjectId: row.id,
      payload: {
        type: input.type,
        reducesVacation: input.reducesVacation,
        paid: input.paid,
        svRelevant: input.svRelevant,
      },
    });
    return {
      type: input.type as ExtendedAbsenceType,
      reducesVacation: row.reducesVacation,
      paid: row.paid,
      svRelevant: row.svRelevant,
      source: 'tenant',
    };
  }
}

/** Hilfsfunktion fuer Verbraucher mit eigener Transaktion (z. B. Export). */
export function mergeAbsencePolicies(
  rows: readonly AbsenceTypeConfigRow[],
): Map<ExtendedAbsenceType, AbsenceTypePolicy> {
  const map = new Map<ExtendedAbsenceType, AbsenceTypePolicy>();
  for (const type of EXTENDED_ABSENCE_TYPES) {
    map.set(type, DEFAULT_ABSENCE_TYPE_POLICIES[type]);
  }
  for (const row of rows) {
    map.set(row.type as ExtendedAbsenceType, {
      reducesVacation: row.reducesVacation,
      paid: row.paid,
      svRelevant: row.svRelevant,
    });
  }
  return map;
}
