import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AccountsService } from '../src/accounts/accounts.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ExportService } from '../src/export/export.service';
import { PayrollMappingService } from '../src/export/payroll-mapping.service';
import { ReprocessingService } from '../src/rules/reprocessing.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { RulesService } from '../src/rules/rules.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// D-02 (ADR-0023): Jahresarbeitszeitkonto. Monatliche Fortschreibung
// Ist - Soll (Soll kalendergenau aus dem Arbeitszeitmodell), Plus-Kappung
// am Periodenende als PROTOKOLLIERTER Buchungssatz, Minus-Uebertrag,
// Ampelstatus nur Self-Service. Parameter sind TV-/BV-Regelparameter.
const stamp = Date.now();
const TENANT = `itest-annual-${stamp}`;

let pool: Pool;
let accounts: AccountsService;
let tenantContext: TenantContextService;
let fullTime: string;
let trustEmp: string;
let capEmp: string;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const resolution = new RuleResolutionService(db, tenantContext);
  const mappings = new PayrollMappingService(db, tenantContext, auditStub);
  const exportService = new ExportService(db, tenantContext, auditStub, workLocations, resolution, mappings);
  const reprocessing = new ReprocessingService(db, tenantContext, auditStub, resolution, workLocations);
  const rules = new RulesService(db, tenantContext, auditStub, reprocessing);
  accounts = new AccountsService(db, tenantContext, auditStub, resolution, exportService);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Hamburg',
      countryCode: 'DE',
      stateCode: 'HH',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );

  const model = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into work_time_models (tenant_id, name, valid_from, target_minutes, trust_based)
       values ($1, 'Vollzeit 40h', '2026-01-01', '{480,480,480,480,480,0,0}', false) returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);
  const trustModel = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into work_time_models (tenant_id, name, valid_from, target_minutes, trust_based)
       values ($1, 'Vertrauensarbeitszeit', '2026-01-01', '{0,0,0,0,0,0,0}', true) returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);

  const createEmployee = async (pn: string, modelId: string | null): Promise<string> =>
    withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into employees (tenant_id, personnel_number, display_name, work_time_model_id)
         values ($1, $2, $2, $3) returning id`,
        [TENANT, pn, modelId],
      ),
    ).then((r) => r.rows[0].id as string);
  fullTime = await createEmployee('ANN-1001', model);
  trustEmp = await createEmployee('ANN-2001', trustModel);
  // Ohne Arbeitszeitmodell: kein Accrual, aber manuell bebuchbar (Kappungs-Szenario).
  capEmp = await createEmployee('ANN-3001', null);

  // Ist: 2 x 8 h im November 2026 (Soll Mo-Fr 480 -> 21 x 480 = 10080).
  for (const day of ['2026-11-10', '2026-11-11']) {
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', $3, 'web'), ($1, $2, 'clock_out', $4, 'web')`,
        [TENANT, fullTime, `${day}T06:00:00Z`, `${day}T14:00:00Z`],
      ),
    );
  }

  // Aktivierung ist TV-Materie: Regelsatz mit den D-02-Parametern.
  const tv = await asTenant(() =>
    rules.createAgreement({
      kind: 'collective_agreement',
      name: `MTV Jahreskonto ${stamp}`,
      validFrom: '2026-01-01',
    }),
  );
  await asTenant(() =>
    rules.createRuleSet({
      name: 'Jahresarbeitszeitkonto',
      layer: 'collective_agreement',
      collectiveAgreementId: tv.id,
      validFrom: '2026-01-01',
      params: {
        annualAccountEnabled: true,
        annualBalancingStartMonth: 1,
        annualCarryoverCapMinutes: 600,
        annualAmberThresholdMinutes: 3000,
        annualRedThresholdMinutes: 4800,
      },
    }),
  );
});

afterAll(async () => {
  await pool.end();
});

describe('D-02: monatliche Fortschreibung (Ist - Soll)', () => {
  it('bucht Ist minus Soll, idempotent; Vertrauensarbeitszeit fuehrt kein Konto', async () => {
    const first = await asTenant(() => accounts.applyAnnualAccrual('2026-11'));
    const mine = first.filter((r) => r.employeeId === fullTime);
    expect(mine).toHaveLength(1);
    // 960 Ist - 10080 Soll (21 Arbeitstage x 480).
    expect(mine[0]!.amount).toBe(960 - 10080);
    expect(mine[0]!.account).toBe('annual_working_time');
    expect(mine[0]!.sourceType).toBe('annual_accrual');
    expect(mine[0]!.sourceId).toBe('2026-11');
    expect(mine[0]!.effectiveDate).toBe('2026-11-30');
    expect(first.some((r) => r.employeeId === trustEmp)).toBe(false);

    const second = await asTenant(() => accounts.applyAnnualAccrual('2026-11'));
    expect(second.filter((r) => r.employeeId === fullTime)).toHaveLength(0);
  });
});

describe('D-02: Kappung am Periodenende (ADR-0023)', () => {
  it('kappt Plus-Salden ueber der Uebertragsgrenze protokolliert; Minus wird uebertragen', async () => {
    // Plus-Saldo 2000 min fuer capEmp (manuelle Korrekturbuchung).
    await asTenant(() =>
      accounts.post({
        employeeId: capEmp,
        account: 'annual_working_time',
        amount: 2000,
        effectiveDate: '2026-10-01',
        reason: 'Testbestand',
      }),
    );
    const posted = await asTenant(() => accounts.applyAnnualCap(2026));
    const capRow = posted.find((r) => r.employeeId === capEmp);
    expect(capRow).toBeDefined();
    expect(capRow!.amount).toBe(-(2000 - 600));
    expect(capRow!.sourceType).toBe('annual_cap');
    expect(capRow!.sourceId).toBe('2026');
    expect(capRow!.effectiveDate).toBe('2026-12-31');
    expect(capRow!.reason).toMatch(/Kappung/);
    // Minus-Saldo (fullTime, -9120) bleibt unangetastet (Uebertrag).
    expect(posted.some((r) => r.employeeId === fullTime)).toBe(false);
    // Idempotent je Periode.
    const again = await asTenant(() => accounts.applyAnnualCap(2026));
    expect(again.some((r) => r.employeeId === capEmp)).toBe(false);
  });
});

describe('D-02: Ampelstatus (nur Self-Service)', () => {
  it('liefert Saldo und Ampel nach Betrags-Schwellen', async () => {
    const green = await asTenant(() => accounts.annualStatus(capEmp));
    // Saldo bis HEUTE: die Kappungsbuchung traegt effective_date 2026-12-31
    // und wirkt erst zum Periodenende - bis dahin zaehlt der volle Bestand.
    expect(green).toEqual({
      enabled: true,
      balanceMinutes: 2000,
      trafficLight: 'green',
      amberThresholdMinutes: 3000,
      redThresholdMinutes: 4800,
    });
    const red = await asTenant(() => accounts.annualStatus(fullTime));
    expect(red.trafficLight).toBe('red');
    expect(red.balanceMinutes).toBe(960 - 10080);
  });
});
