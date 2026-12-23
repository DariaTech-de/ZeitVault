import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AbsencePolicyService } from '../src/absence/absence-policy.service';
import { AccountsService } from '../src/accounts/accounts.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ExportService } from '../src/export/export.service';
import { PayrollMappingService } from '../src/export/payroll-mapping.service';
import { ReprocessingService } from '../src/rules/reprocessing.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { RulesService } from '../src/rules/rules.service';
import { VacationService } from '../src/vacation/vacation.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// I-01 (Paragraf 249 HGB): Bewertungsbasis fuer Urlaubs- und
// Ueberstundenrueckstellungen zum Stichtag - offene Urlaubstage x Tagessatz,
// Ueberstundensaldo x Stundensatz. Geld als Cent-Integer (C-06); ohne
// bewertbare Saetze werden Mengen OHNE Betrag ausgewiesen (kein stiller
// 8-h-Default fuer den Tagessatz).
const stamp = Date.now();
const TENANT = `itest-accr-${stamp}`;

let pool: Pool;
let exportService: ExportService;
let vacation: VacationService;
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
  const policies = new AbsencePolicyService(db, tenantContext, auditStub);
  const mappings = new PayrollMappingService(db, tenantContext, auditStub);
  vacation = new VacationService(db, tenantContext, auditStub, workLocations, policies);
  accounts = new AccountsService(db, tenantContext, auditStub, resolution);
  exportService = new ExportService(
    db, tenantContext, auditStub, workLocations, resolution, mappings, vacation,
  );

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  // 40-h-Woche als TV-Vertragsmass (fuer den Tagessatz: 40 h / 5 Tage = 8 h).
  const tv = await asTenant(() =>
    rules.createAgreement({
      kind: 'collective_agreement',
      name: `MTV 40h ${stamp}`,
      validFrom: '2026-01-01',
    }),
  );
  await asTenant(() =>
    rules.createRuleSet({
      name: 'Vertragsmass 40 h',
      layer: 'collective_agreement',
      collectiveAgreementId: tv.id,
      validFrom: '2026-01-01',
      params: { contractualWeeklyMinutes: 40 * 60 },
    }),
  );

  // Mitarbeitender: 30 EUR/h Grundlohn, 5-Tage-Woche, Eintritt 2026.
  emp = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name, hourly_base_wage_cents, hired_at)
       values ($1, 'ACC-1001', 'Rueckstellung Probe', 3000, '2026-01-01') returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);
  await asTenant(() =>
    vacation.setProfile({ employeeId: emp, validFrom: '2026-01-01', workdaysPerWeek: 5 }),
  );
  // Ueberstundensaldo 10 h zum Stichtag.
  await asTenant(() =>
    accounts.post({
      employeeId: emp,
      account: 'overtime',
      amount: 600,
      effectiveDate: '2026-11-30',
      reason: 'Mehrarbeit November',
      sourceType: 'manual',
      sourceId: 'itest-ot',
    }),
  );
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('I-01: Rueckstellungsbasis zum Stichtag', () => {
  it('AK: offene Urlaubstage x Tagessatz und Ueberstundensaldo x Stundensatz, als Export protokolliert', async () => {
    const result = await asTenant(() => exportService.runAccruals('2026-12-31'));
    expect(result.kind).toBe('accrual_basis');
    const line = result.content.split('\n').find((l) => l.startsWith('ACC-1001'));
    expect(line).toBeTruthy();
    const cols = line!.split(',');
    // Spalten: personnel_number, vacation_days_open, vacation_day_rate_cents,
    // vacation_accrual_cents, overtime_minutes, hourly_rate_cents, overtime_accrual_cents
    expect(cols[1]).toBe('20'); // 20 offene Tage (nichts genommen)
    expect(cols[2]).toBe('24000'); // 8 h x 30 EUR = 240 EUR Tagessatz
    expect(cols[3]).toBe('480000'); // 20 x 240 EUR = 4800 EUR
    expect(cols[4]).toBe('600'); // 10 h Ueberstunden
    expect(cols[5]).toBe('3000'); // 30 EUR/h
    expect(cols[6]).toBe('30000'); // 10 h x 30 EUR = 300 EUR
    expect(result.checksum).toBeTruthy();
  });

  it('ohne Grundlohn oder Vertragsmass bleiben Mengen ohne Betrag (kein stiller Default)', async () => {
    const other = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into employees (tenant_id, personnel_number, display_name, hired_at)
         values ($1, 'ACC-1002', 'Ohne Satz', '2026-01-01') returning id`,
        [TENANT],
      ),
    ).then((r) => r.rows[0].id as string);
    await asTenant(() =>
      vacation.setProfile({ employeeId: other, validFrom: '2026-01-01', workdaysPerWeek: 5 }),
    );
    const result = await asTenant(() => exportService.runAccruals('2026-12-31'));
    const line = result.content.split('\n').find((l) => l.startsWith('ACC-1002'));
    const cols = line!.split(',');
    expect(cols[1]).toBe('20');
    expect(cols[2]).toBe(''); // kein Tagessatz ohne Grundlohn
    expect(cols[3]).toBe('');
    expect(cols[6]).toBe('');
  });
});
