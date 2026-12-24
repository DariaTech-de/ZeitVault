import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  type AccountBalance,
  type AccountKind,
  type AccountTransaction,
  type AnnualTrafficLight,
  type StatementLine,
  annualCapAmount,
  annualPeriodOf,
  annualTrafficLight,
  buildStatement,
  computeBalances,
  sumTargetMinutes,
} from '@zeitvault/domain';
import type { PostAccountTransaction } from '@zeitvault/types';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import {
  type AccountTransactionRow,
  accountTransactions,
  employees,
  workTimeModels,
} from '../db/schema';
import { ExportService } from '../export/export.service';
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
    // Optional wie VacationService im ExportService: Alt-Instanziierungen
    // ohne Export-Abhaengigkeit bleiben gueltig; die Jahreskonto-Laeufe
    // verlangen ihn explizit.
    @Optional() private readonly exportService?: ExportService,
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

  /**
   * D-02 (ADR-0023): monatliche Fortschreibung des Jahresarbeitszeitkontos.
   * Bucht je Mitarbeitendem `Ist - Soll` der Periode (Ist = bewertete
   * Arbeitszeit wie im Lohnexport; Soll kalendergenau aus dem
   * Arbeitszeitmodell). Nur fuer Mitarbeitende, deren Regelstand zum
   * Periodenende `annualAccountEnabled` hat; Vertrauensarbeitszeit fuehrt
   * kein Konto. Idempotent je (Mitarbeitendem, Periode); Herkunft
   * 'annual_accrual'/YYYY-MM (D-04-Rueckverfolgbarkeit, Audit via post).
   */
  async applyAnnualAccrual(
    period: string,
    employeeId?: string,
  ): Promise<AccountTransactionRow[]> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      throw new BadRequestException(`Ungueltige Periode '${period}' (erwartet YYYY-MM).`);
    }
    if (!this.exportService) {
      throw new Error('Jahreskonto-Fortschreibung benoetigt den ExportService.');
    }
    const ctx = this.tenantContext.require();
    const [yearStr, monthStr] = period.split('-');
    const lastDay = new Date(Date.UTC(Number(yearStr), Number(monthStr), 0)).getUTCDate();
    const periodStart = `${period}-01`;
    const periodEnd = `${period}-${String(lastDay).padStart(2, '0')}`;

    const { staff, modelById, existing } = await this.loadAnnualContext(ctx.tenantId, [
      'annual_accrual',
    ]);
    const actualByPn = await this.exportService.actualWorkMinutesByPersonnelNumber(
      periodStart,
      periodEnd,
    );
    const resolvers = await this.annualResolvers();

    const posted: AccountTransactionRow[] = [];
    for (const emp of staff) {
      if (employeeId && emp.id !== employeeId) continue;
      if (existing.some((t) => t.employeeId === emp.id && t.sourceType === 'annual_accrual' && t.sourceId === period)) {
        continue;
      }
      const params = resolvers(emp.id)(periodEnd).params;
      if (!params.annualAccountEnabled) continue;
      const model = emp.workTimeModelId ? modelById.get(emp.workTimeModelId) : undefined;
      if (!model) continue;
      const target = sumTargetMinutes(model, periodStart, periodEnd);
      if (target === null) continue; // Vertrauensarbeitszeit (A-07).
      const actual = actualByPn.get(emp.personnelNumber) ?? 0;
      const amount = actual - target;
      if (amount === 0) continue;
      posted.push(
        await this.post({
          employeeId: emp.id,
          account: 'annual_working_time',
          amount,
          effectiveDate: periodEnd,
          reason: `Fortschreibung Jahresarbeitszeitkonto ${period}: Ist ${actual} min - Soll ${target} min.`,
          sourceType: 'annual_accrual',
          sourceId: period,
        }),
      );
    }
    return posted;
  }

  /**
   * D-02 (ADR-0023): Kappungslauf am Ende des Ausgleichszeitraums, der im
   * angegebenen Jahr beginnt (Startmonat je Regelstand). Plus-Salden ueber
   * `annualCarryoverCapMinutes` werden als PROTOKOLLIERTER Buchungssatz
   * gekappt (-1 = unbegrenzter Uebertrag, 0 = kein Uebertrag); Minus-Salden
   * werden uebertragen. Idempotent je (Mitarbeitendem, Periode).
   */
  async applyAnnualCap(startYear: number, employeeId?: string): Promise<AccountTransactionRow[]> {
    if (!Number.isInteger(startYear) || startYear < 2000 || startYear > 2200) {
      throw new BadRequestException(`Ungueltiges Jahr '${startYear}'.`);
    }
    const ctx = this.tenantContext.require();
    const periodKey = String(startYear);
    const { staff, existing } = await this.loadAnnualContext(ctx.tenantId, [
      'annual_cap',
      'annual_accrual',
    ]);
    const resolvers = await this.annualResolvers();

    const posted: AccountTransactionRow[] = [];
    for (const emp of staff) {
      if (employeeId && emp.id !== employeeId) continue;
      if (existing.some((t) => t.employeeId === emp.id && t.sourceType === 'annual_cap' && t.sourceId === periodKey)) {
        continue;
      }
      const probeParams = resolvers(emp.id)(`${periodKey}-12-31`).params;
      if (!probeParams.annualAccountEnabled) continue;
      const { end } = annualPeriodOf(startYear, probeParams.annualBalancingStartMonth);
      const params = resolvers(emp.id)(end).params;
      const balance = await this.annualBalance(emp.id, end);
      const amount = annualCapAmount(balance, params.annualCarryoverCapMinutes);
      if (amount === 0) continue;
      posted.push(
        await this.post({
          employeeId: emp.id,
          account: 'annual_working_time',
          amount,
          effectiveDate: end,
          reason:
            `Kappung Jahresarbeitszeitkonto auf ${params.annualCarryoverCapMinutes} min ` +
            `(Ausgleichszeitraum ${periodKey}, Saldo ${balance} min).`,
          sourceType: 'annual_cap',
          sourceId: periodKey,
        }),
      );
    }
    return posted;
  }

  /**
   * D-02: Ampelstatus des Jahresarbeitszeitkontos - NUR fuer den
   * Self-Service der betroffenen Person (ADR-0023: keine Benachrichtigung
   * an Fuehrungskraefte, BetrVG Paragraf 87).
   */
  async annualStatus(employeeId: string): Promise<{
    enabled: boolean;
    balanceMinutes: number;
    trafficLight: AnnualTrafficLight | null;
    amberThresholdMinutes: number;
    redThresholdMinutes: number;
  }> {
    const today = new Date().toISOString().slice(0, 10);
    const resolvers = await this.annualResolvers();
    const params = resolvers(employeeId)(today).params;
    const balance = await this.annualBalance(employeeId, today);
    if (!params.annualAccountEnabled) {
      return {
        enabled: false,
        balanceMinutes: balance,
        trafficLight: null,
        amberThresholdMinutes: 0,
        redThresholdMinutes: 0,
      };
    }
    return {
      enabled: true,
      balanceMinutes: balance,
      trafficLight: annualTrafficLight(
        balance,
        params.annualAmberThresholdMinutes,
        params.annualRedThresholdMinutes,
      ),
      amberThresholdMinutes: params.annualAmberThresholdMinutes,
      redThresholdMinutes: params.annualRedThresholdMinutes,
    };
  }

  /** Mitarbeitende, Arbeitszeitmodelle und vorhandene Jahreskonto-Buchungen. */
  private async loadAnnualContext(
    tenantId: string,
    sourceTypes: string[],
  ): Promise<{
    staff: Array<{ id: string; personnelNumber: string; workTimeModelId: string | null }>;
    modelById: Map<
      string,
      { targetMinutes: number[]; validFrom: string; validTo: string | null; trustBased: boolean }
    >;
    existing: AccountTransactionRow[];
  }> {
    const [staff, models, existing] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      return Promise.all([
        tx
          .select({
            id: employees.id,
            personnelNumber: employees.personnelNumber,
            workTimeModelId: employees.workTimeModelId,
          })
          .from(employees)
          .where(eq(employees.tenantId, tenantId)),
        tx.select().from(workTimeModels).where(eq(workTimeModels.tenantId, tenantId)),
        tx
          .select()
          .from(accountTransactions)
          .where(
            and(
              eq(accountTransactions.tenantId, tenantId),
              eq(accountTransactions.account, 'annual_working_time'),
            ),
          ),
      ]);
    });
    return {
      staff,
      modelById: new Map(models.map((m) => [m.id, m])),
      existing: existing.filter((t) => t.sourceType !== null && sourceTypes.includes(t.sourceType)),
    };
  }

  /** Stichtagsaufloesung der Regelparameter je Mitarbeitendem (G-06). */
  private async annualResolvers(): Promise<
    (employeeId: string) => ReturnType<RuleResolutionService['buildResolver']>
  > {
    const activeRuleSets = await this.rules.loadActiveRuleSets();
    const memberships = await this.rules.loadGroupMemberships();
    const birthDates = await this.rules.loadBirthDates();
    return (employeeId: string) =>
      this.rules.buildResolver(
        this.rules.sourcesFor(activeRuleSets, employeeId, memberships),
        birthDates.get(employeeId) ?? null,
      );
  }

  /** Saldo des Jahresarbeitszeitkontos bis einschliesslich `asOf`. */
  private async annualBalance(employeeId: string, asOf: string): Promise<number> {
    const txs = await this.load(employeeId);
    return txs
      .filter((t) => t.account === 'annual_working_time' && t.effectiveDate <= asOf)
      .reduce((sum, t) => sum + t.amount, 0);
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
