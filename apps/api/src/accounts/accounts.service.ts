import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  type AccountBalance,
  type AccountKind,
  type AccountTransaction,
  type StatementLine,
  buildStatement,
  computeBalances,
} from '@zeitvault/domain';
import type { PostAccountTransaction } from '@zeitvault/types';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import { type AccountTransactionRow, accountTransactions } from '../db/schema';
import { DB, type Database } from '../db/tokens';
import { RuleResolutionService } from '../rules/rule-resolution.service';

function toDomain(row: AccountTransactionRow): AccountTransaction {
  return {
    account: row.account,
    amount: row.amount,
    effectiveDate: row.effectiveDate,
    reason: row.reason ?? undefined,
    // D-04: Herkunft bis auf den Ursprungs-Eintrag rueckverfolgbar.
    sourceType: row.sourceType ?? undefined,
    sourceId: row.sourceId ?? undefined,
  };
}

@Injectable()
export class AccountsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
    private readonly rules: RuleResolutionService,
  ) {}

  /** Bucht eine (append-only) Kontobewegung und protokolliert sie (Invariante 2). */
  async post(input: PostAccountTransaction): Promise<AccountTransactionRow> {
    const ctx = this.tenantContext.require();
    const row = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const inserted = await tx
        .insert(accountTransactions)
        .values({
          tenantId: ctx.tenantId,
          employeeId: input.employeeId,
          account: input.account,
          amount: input.amount,
          effectiveDate: input.effectiveDate,
          reason: input.reason ?? null,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
        })
        .returning();
      return inserted[0];
    });
    if (!row) {
      throw new Error('Kontobuchung konnte nicht gespeichert werden.');
    }
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'account.post',
      actorId: ctx.userId,
      subjectType: 'account_transaction',
      subjectId: row.id,
      payload: {
        account: row.account,
        amount: row.amount,
        effectiveDate: row.effectiveDate,
        employeeId: row.employeeId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
      },
    });
    return row;
  }

  /**
   * D-01: Kappungslauf des Gleitzeitkontos fuer eine Periode (YYYY-MM).
   * Grenze ist der Regelparameter `flextimeCapMinutes` (0 = keine Grenze,
   * kein Eingriff). Liegt der Saldo zum Periodenende darueber, wird die
   * Differenz als PROTOKOLLIERTER BUCHUNGSSATZ gekappt (Grund, Herkunft
   * 'flextime_cap'/Periode, AuditEvent via post) - kein stiller Verlust.
   * Idempotent je (Mitarbeitendem, Periode). Die VERFALLSREGEL ist als
   * Stichtags-Kappung abgebildet: derselbe Lauf mit dem Grenzwert der
   * Verfallsregel zum Stichtag.
   */
  async applyFlextimeCap(
    period: string,
    employeeId?: string,
  ): Promise<AccountTransactionRow[]> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      throw new Error(`Ungueltige Periode '${period}' (erwartet YYYY-MM).`);
    }
    const ctx = this.tenantContext.require();
    const [yearStr, monthStr] = period.split('-');
    const lastDay = new Date(Date.UTC(Number(yearStr), Number(monthStr), 0)).getUTCDate();
    const periodEnd = `${period}-${String(lastDay).padStart(2, '0')}`;

    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(accountTransactions)
        .where(
          and(
            eq(accountTransactions.tenantId, ctx.tenantId),
            eq(accountTransactions.account, 'flextime'),
          ),
        )
        .orderBy(asc(accountTransactions.effectiveDate));
    });

    const byEmployee = new Map<string, AccountTransactionRow[]>();
    for (const row of rows) {
      if (employeeId && row.employeeId !== employeeId) continue;
      const bucket = byEmployee.get(row.employeeId) ?? [];
      bucket.push(row);
      byEmployee.set(row.employeeId, bucket);
    }

    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();

    const posted: AccountTransactionRow[] = [];
    for (const [emp, txs] of byEmployee) {
      // Idempotenz: eine Kappungsbuchung je Mitarbeitendem und Periode.
      if (txs.some((t) => t.sourceType === 'flextime_cap' && t.sourceId === period)) continue;
      const packageFor = this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, emp, memberships),
        birthDates.get(emp) ?? null,
      );
      const cap = packageFor(periodEnd).params.flextimeCapMinutes;
      if (cap <= 0) continue; // keine Grenze konfiguriert
      const balance = txs
        .filter((t) => t.effectiveDate <= periodEnd)
        .reduce((sum, t) => sum + t.amount, 0);
      if (balance <= cap) continue;
      const row = await this.post({
        employeeId: emp,
        account: 'flextime',
        amount: -(balance - cap),
        effectiveDate: periodEnd,
        reason: `Kappung Gleitzeitkonto auf ${cap} min (Periode ${period}, Saldo ${balance} min).`,
        sourceType: 'flextime_cap',
        sourceId: period,
      });
      posted.push(row);
    }
    return posted;
  }

  /** Salden aller Kontoarten eines Mitarbeitenden. */
  async balances(employeeId: string): Promise<AccountBalance[]> {
    return computeBalances(await this.load(employeeId));
  }

  /** Kontoauszug (laufender Saldo) eines Mitarbeitenden, optional je Kontoart. */
  async statement(employeeId: string, account?: AccountKind): Promise<StatementLine[]> {
    return buildStatement(await this.load(employeeId), account);
  }

  private async load(employeeId: string): Promise<AccountTransaction[]> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(accountTransactions)
        .where(
          and(
            eq(accountTransactions.tenantId, ctx.tenantId),
            eq(accountTransactions.employeeId, employeeId),
          ),
        )
        .orderBy(asc(accountTransactions.effectiveDate));
    });
    return rows.map(toDomain);
  }
}
