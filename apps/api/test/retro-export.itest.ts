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
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// F-04 AK: Korrektur eines Januar-Eintrags im Maerz -> Differenz-Lohnart im
// Maerz-Export, Januar-Export unveraendert reproduzierbar (ADR-0020:
// Differenz zwischen zwei created_at-Kappungsstaenden, zustandslos).
const stamp = Date.now();
const TENANT = `itest-retro-${stamp}`;

let pool: Pool;
let exportService: ExportService;
let mappings: PayrollMappingService;
let periods: PeriodService;
let tenantContext: TenantContextService;
let emp: string;
let januaryBefore: string;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const rules = new RuleResolutionService(db, tenantContext);
  mappings = new PayrollMappingService(db, tenantContext, auditStub);
  exportService = new ExportService(db, tenantContext, auditStub, workLocations, rules, mappings);
  periods = new PeriodService(db, tenantContext, auditStub, workLocations, rules);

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
       values ($1, 'RT-1001', 'Retro Probe') returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);
  // Januar-Schicht 07:00-15:00 UTC (8 h).
  await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
       values ($1, $2, 'clock_in', '2026-01-12T07:00:00.000Z', 'web'),
              ($1, $2, 'clock_out', '2026-01-12T15:00:00.000Z', 'web')`,
      [TENANT, emp],
    ),
  );
  // Freigabekette + Freeze fuer Januar und Februar (Korrektur landet im Maerz).
  for (const period of ['2026-01', '2026-02']) {
    await asTenant(() => periods.approveEmployee(period));
    await asTenant(() => periods.approveManager(period));
    await asTenant(() => periods.freeze(period));
  }
  januaryBefore = (await asTenant(() => exportService.runPayroll('2026-01-01', '2026-01-31'))).content;

  // Die Korrektur NACH beiden Freezes: clock_out 15:00 -> 17:00 (+2 h).
  const original = await withTenant(pool, TENANT, (c) =>
    c.query(
      `select id from stamp_events
       where tenant_id = $1 and employee_id = $2 and kind = 'clock_out'`,
      [TENANT, emp],
    ),
  ).then((r) => r.rows[0].id as string);
  await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source, corrects_event_id, correction_reason)
       values ($1, $2, 'clock_out', '2026-01-12T17:00:00.000Z', 'web', $3, 'Genehmigte Korrektur: Schichtende falsch erfasst')`,
      [TENANT, emp, original],
    ),
  );
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('F-04: Retro-Differenz im Folgemonat, Ursprungsmonat unangetastet', () => {
  it('ohne Differenz-Lohnart wird die Differenz als offen gemeldet, nicht still vermischt', async () => {
    const march = await asTenant(() => exportService.runPayroll('2026-03-01', '2026-03-31'));
    expect(march.content).not.toContain('RT-1001');
    expect(march.unmapped).toEqual([
      { category: 'work_time', value: 120, retroPeriod: '2026-01' },
    ]);
  });

  it('AK: Differenz-Lohnart im Maerz-Export; Januar-Export byte-identisch reproduzierbar', async () => {
    await asTenant(() =>
      mappings.set({ category: 'work_time', lohnart: '100', retroLohnart: '900' }),
    );
    const march = await asTenant(() => exportService.runPayroll('2026-03-01', '2026-03-31'));
    expect(march.content).toContain('RT-1001,work_time,900,,,,120,minutes,,2026-01');

    const january = await asTenant(() => exportService.runPayroll('2026-01-01', '2026-01-31'));
    expect(january.content).toBe(januaryBefore);
    expect(january.content).toContain('RT-1001,work_time,100,,,,480,minutes');
  });

  it('der Februar-Export (vor der Korrektur eingefroren) zeigt KEINE Differenz', async () => {
    const february = await asTenant(() => exportService.runPayroll('2026-02-01', '2026-02-28'));
    expect(february.content).not.toContain('RT-1001');
  });
});
