import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ExportService } from '../src/export/export.service';
import { PayrollMappingService } from '../src/export/payroll-mapping.service';
import { PeriodService } from '../src/period/period.service';
import { ReprocessingService } from '../src/rules/reprocessing.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { RulesService } from '../src/rules/rules.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// ADR-0022 (findings Nr. 15, B-10-Rest): Der REGELBESTAND ist je
// eingefrorener Periode gekappt (created_at/deactivated_at, "as of
// frozen_at"). Ein rueckwirkend angelegter Regelsatz laesst den
// eingefrorenen Export byte-identisch und bucht seine Wirkung als
// Retro-Differenz im Folgemonat (F-04).
const stamp = Date.now();
const TENANT = `itest-rfreeze-${stamp}`;

let pool: Pool;
let exportService: ExportService;
let periods: PeriodService;
let rules: RulesService;
let tenantContext: TenantContextService;
let januaryBefore: string;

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
  periods = new PeriodService(db, tenantContext, auditStub, workLocations, resolution);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  await asTenant(() =>
    mappings.set({ category: 'work_time', lohnart: '100', retroLohnart: '900' }),
  );

  const emp = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name)
       values ($1, 'RF-1001', 'Regelstand Probe') returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);
  // Grenzschicht Sa 31.01.2026 22:00 CET - So 01.02. 06:00 CET (8 h); der
  // Standard 'shift_start' ordnet alles dem Januar zu.
  await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
       values ($1, $2, 'clock_in', '2026-01-31T21:00:00.000Z', 'web'),
              ($1, $2, 'clock_out', '2026-02-01T05:00:00.000Z', 'web')`,
      [TENANT, emp],
    ),
  );
  for (const period of ['2026-01', '2026-02']) {
    await asTenant(() => periods.approveEmployee(period));
    await asTenant(() => periods.approveManager(period));
    await asTenant(() => periods.freeze(period));
  }
  januaryBefore = (await asTenant(() => exportService.runPayroll('2026-01-01', '2026-01-31'))).content;
  expect(januaryBefore).toContain('RF-1001,work_time,100,,,,480,minutes');

  // NACH beiden Freezes: rueckwirkender TV-Regelsatz stellt die
  // Monats-Zuordnung auf minutengenaue Splittung um (wirkt ab 01.01.).
  const tv = await asTenant(() =>
    rules.createAgreement({
      kind: 'collective_agreement',
      name: `MTV Retro-Splittung ${stamp}`,
      validFrom: '2026-01-01',
    }),
  );
  await asTenant(() =>
    rules.createRuleSet({
      name: 'Rueckwirkende Monats-Splittung',
      layer: 'collective_agreement',
      collectiveAgreementId: tv.id,
      validFrom: '2026-01-01',
      params: { monthBoundaryAllocation: 'minute_split' },
    }),
  );
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('ADR-0022: Regelstand ist je eingefrorener Periode gekappt', () => {
  it('der rueckwirkende Regelsatz laesst den eingefrorenen Januar byte-identisch', async () => {
    const january = await asTenant(() => exportService.runPayroll('2026-01-01', '2026-01-31'));
    expect(january.content).toBe(januaryBefore);
  });

  it('die Regelaenderung bucht als Retro-Differenz im Folgemonat (F-04)', async () => {
    const march = await asTenant(() => exportService.runPayroll('2026-03-01', '2026-03-31'));
    // minute_split verschiebt 360 min vom Januar in den Februar:
    // Januar -360, Februar +360 - jeweils unter der Differenz-Lohnart.
    expect(march.content).toContain('RF-1001,work_time,900,,,,-360,minutes,,2026-01');
    expect(march.content).toContain('RF-1001,work_time,900,,,,360,minutes,,2026-02');
  });
});
