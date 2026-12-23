import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import { analyticsSettings } from '../db/schema';
import { DB, type Database } from '../db/tokens';

/** H-01: k-Anonymitaets-Schwelle fuer aggregierte Auswertungen. */
export const K_ANONYMITY = 5;

export interface AnalyticsSettings {
  /**
   * Individuelle Leistungsauswertung aktiv? Deaktiviert liefern
   * Auswertungen nur aggregierte/anonymisierte Daten (k >= 5).
   * Mitbestimmungspflichtige Einstellung (Paragraf 87 Abs. 1 Nr. 6 BetrVG).
   */
  individualEvaluation: boolean;
}

@Injectable()
export class AnalyticsSettingsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
  ) {}

  async get(): Promise<AnalyticsSettings> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(analyticsSettings)
        .where(eq(analyticsSettings.tenantId, ctx.tenantId));
    });
    return { individualEvaluation: rows[0]?.individualEvaluation ?? true };
  }

  async set(input: AnalyticsSettings): Promise<AnalyticsSettings> {
    const ctx = this.tenantContext.require();
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      await tx
        .insert(analyticsSettings)
        .values({
          tenantId: ctx.tenantId,
          individualEvaluation: input.individualEvaluation,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [analyticsSettings.tenantId],
          set: { individualEvaluation: input.individualEvaluation, updatedAt: new Date() },
        });
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'analytics.configure',
      actorId: ctx.userId,
      subjectType: 'analytics_settings',
      subjectId: ctx.tenantId,
      payload: { individualEvaluation: input.individualEvaluation },
    });
    return input;
  }
}
