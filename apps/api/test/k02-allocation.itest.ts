import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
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

// K-02 AK: Nachtschicht 31.01. 22:00 - 01.02. 06:00 ueber die Monatsgrenze -
// die Zuordnungsregel ist KONFIGURIERBAR (Schichtbeginn vs. minutengenaue
// Splittung) und dokumentiert; kein impliziter Default (der Standard
// 'shift_start' ist mit ADR-0018 explizit beschlossen).
const stamp = Date.now();
const TENANT = `itest-k02-${stamp}`;

let pool: Pool;
let exportService: ExportService;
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
  const mappings = new PayrollMappingService(db, tenantContext, auditStub);
  exportService = new ExportService(db, tenantContext, auditStub, workLocations, resolution, mappings);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  await asTenant(() => mappings.set({ category: 'work_time', lohnart: '100' }));

  emp = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name)
       values ($1, 'K2-1001', 'Grenzschicht Probe') returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);
  // Sa 31.01.2026 22:00 CET = 21:00Z bis So 01.02. 06:00 CET = 05:00Z.
  await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
       values ($1, $2, 'clock_in', '2026-01-31T21:00:00.000Z', 'web'),
              ($1, $2, 'clock_out', '2026-02-01T05:00:00.000Z', 'web')`,
      [TENANT, emp],
    ),
  );
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

function workTimeMinutes(content: string): number | null {
  const line = content.split('\n').find((l) => l.startsWith('K2-1001,work_time'));
  return line ? Number(line.split(',')[6]) : null;
}

describe('K-02: konfigurierbare Monats-Zuordnung der Grenzschicht', () => {
  it("Standard 'shift_start' (ADR-0018): alle 8 h im Januar, Februar leer", async () => {
    const jan = await asTenant(() => exportService.runPayroll('2026-01-01', '2026-01-31'));
    const feb = await asTenant(() => exportService.runPayroll('2026-02-01', '2026-02-28'));
    expect(workTimeMinutes(jan.content)).toBe(480);
    expect(workTimeMinutes(feb.content)).toBeNull();
  });

  it("per TV-Regelsatz auf 'minute_split': 2 h Januar, 6 h Februar", async () => {
    const tv = await asTenant(() =>
      rules.createAgreement({
        kind: 'collective_agreement',
        name: `MTV Splittung ${stamp}`,
        validFrom: '2026-01-01',
      }),
    );
    await asTenant(() =>
      rules.createRuleSet({
        name: 'Minutengenaue Monats-Splittung',
        layer: 'collective_agreement',
        collectiveAgreementId: tv.id,
        validFrom: '2026-01-01',
        params: { monthBoundaryAllocation: 'minute_split' },
      }),
    );
    const jan = await asTenant(() => exportService.runPayroll('2026-01-01', '2026-01-31'));
    const feb = await asTenant(() => exportService.runPayroll('2026-02-01', '2026-02-28'));
    expect(workTimeMinutes(jan.content)).toBe(120);
    expect(workTimeMinutes(feb.content)).toBe(360);
  });
});
