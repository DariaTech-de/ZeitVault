import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AccountsService } from '../src/accounts/accounts.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ReprocessingService } from '../src/rules/reprocessing.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { RulesService } from '../src/rules/rules.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// D-01: Kappungsgrenze des Gleitzeitkontos als Regelparameter; die Kappung
// erzeugt einen PROTOKOLLIERTEN BUCHUNGSSATZ (kein stiller Verlust) und ist
// idempotent je Periode. Die Verfallsregel ist als Stichtags-Kappung
// abgebildet (gleicher Mechanismus, anderer Zeitpunkt/Grenzwert).
const stamp = Date.now();
const TENANT = `itest-flex-${stamp}`;

let pool: Pool;
let accounts: AccountsService;
let rules: RulesService;
let tenantContext: TenantContextService;
let emp: string;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const resolution = new RuleResolutionService(db, tenantContext);
  const reprocessing = new ReprocessingService(db, tenantContext, auditStub, resolution, workLocations);
  rules = new RulesService(db, tenantContext, auditStub, reprocessing);
  accounts = new AccountsService(db, tenantContext, auditStub, resolution);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  emp = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name)
       values ($1, 'FLX-1001', 'Gleitzeit Probe') returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);

  const tv = await asTenant(() =>
    rules.createAgreement({
      kind: 'collective_agreement',
      name: `MTV Gleitzeit ${stamp}`,
      validFrom: '2026-01-01',
    }),
  );
  await asTenant(() =>
    rules.createRuleSet({
      name: 'Gleitzeit-Kappung 5 h',
      layer: 'collective_agreement',
      collectiveAgreementId: tv.id,
      validFrom: '2026-01-01',
      params: { flextimeCapMinutes: 300 },
    }),
  );
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('D-01: Kappung als protokollierter Buchungssatz', () => {
  it('AK: Saldo ueber der Grenze wird per Buchungssatz gekappt - kein stiller Verlust', async () => {
    for (const [amount, date] of [
      [400, '2026-11-05'],
      [200, '2026-11-19'],
    ] as const) {
      await asTenant(() =>
        accounts.post({
          employeeId: emp,
          account: 'flextime',
          amount,
          effectiveDate: date,
          reason: 'Gleitzeit-Aufbau',
          sourceType: 'manual',
          sourceId: `itest-${date}`,
        }),
      );
    }
    const result = await asTenant(() => accounts.applyFlextimeCap('2026-11'));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ employeeId: emp, amount: -300 });

    const lines = await asTenant(() => accounts.statement(emp, 'flextime'));
    const capLine = lines.find((l) => l.sourceType === 'flextime_cap');
    expect(capLine).toMatchObject({
      amount: -300,
      sourceId: '2026-11',
      runningBalance: 300,
    });
    expect(capLine?.reason).toContain('Kappung');

    const balances = await asTenant(() => accounts.balances(emp));
    expect(balances.find((b) => b.account === 'flextime')?.balance).toBe(300);
  });

  it('der Kappungslauf ist idempotent je Periode', async () => {
    const again = await asTenant(() => accounts.applyFlextimeCap('2026-11'));
    expect(again).toHaveLength(0);
    const balances = await asTenant(() => accounts.balances(emp));
    expect(balances.find((b) => b.account === 'flextime')?.balance).toBe(300);
  });

  it('ohne konfigurierte Grenze (Parameter 0) kappt der Lauf nichts', async () => {
    const other = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into employees (tenant_id, personnel_number, display_name)
         values ($1, 'FLX-1002', 'Ohne Grenze') returning id`,
        [TENANT],
      ),
    ).then((r) => r.rows[0].id as string);
    // FLX-1002 gehoert keiner Gruppe an; der TV gilt mandantenweit - fuer den
    // Nachweis nutzen wir eine Periode VOR Gueltigkeit des Regelsatzes.
    await asTenant(() =>
      accounts.post({
        employeeId: other,
        account: 'flextime',
        amount: 900,
        effectiveDate: '2025-11-10',
        reason: 'Gleitzeit-Aufbau',
        sourceType: 'manual',
        sourceId: 'itest-2025',
      }),
    );
    const result = await asTenant(() => accounts.applyFlextimeCap('2025-11'));
    expect(result).toHaveLength(0);
  });
});
