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

// F-05: Jeder Export ist reproduzierbar - gleicher Zeitraum + gleicher
// Datenstand -> byte-identisches Ergebnis. Fuer eingefrorene Perioden ist
// der Datenstand ueber die created_at-Kappung am frozen_at DAUERHAFT fixiert
// (ADR-0020); der Exportinhalt selbst wird am ExportJob aufbewahrt.
const stamp = Date.now();
const TENANT = `itest-repro-${stamp}`;

let pool: Pool;
let exportService: ExportService;
let periods: PeriodService;
let tenantContext: TenantContextService;
let emp: string;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const rules = new RuleResolutionService(db, tenantContext);
  const mappings = new PayrollMappingService(db, tenantContext, auditStub);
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
       values ($1, 'RP-1001', 'Repro Probe') returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);
  await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
       values ($1, $2, 'clock_in', '2026-08-10T06:00:00.000Z', 'web'),
              ($1, $2, 'clock_out', '2026-08-10T14:00:00.000Z', 'web')`,
      [TENANT, emp],
    ),
  );
  await asTenant(() => periods.approveEmployee('2026-08'));
  await asTenant(() => periods.approveManager('2026-08'));
  await asTenant(() => periods.freeze('2026-08'));
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('F-05: eingefrorene Periode ist byte-identisch reproduzierbar', () => {
  it('zwei Laeufe liefern identischen Inhalt und identische Pruefsumme; der Inhalt ist am Job archiviert', async () => {
    const first = await asTenant(() => exportService.runPayroll('2026-08-01', '2026-08-31'));
    const second = await asTenant(() => exportService.runPayroll('2026-08-01', '2026-08-31'));
    expect(first.content).toContain('RP-1001,work_time,100,,,,480,minutes');
    expect(second.content).toBe(first.content);
    expect(second.checksum).toBe(first.checksum);

    // Der Exportinhalt selbst wird aufbewahrt (Byte-Anker, ADR-0020).
    const archived = await asTenant(() => exportService.getJob(first.jobId));
    expect(archived?.content).toBe(first.content);
  });

  it('AK-Kern: eine Korrektur NACH dem Freeze aendert den Ursprungsmonat NICHT (created_at-Kappung)', async () => {
    const before = await asTenant(() => exportService.runPayroll('2026-08-01', '2026-08-31'));
    // Korrekturweg-Ereignis nach dem Freeze: ueberschreibt das clock_out und
    // verlaengert die Schicht um 2 h (echte Korrektur mit corrects_event_id).
    const original = await withTenant(pool, TENANT, (c) =>
      c.query(
        `select id from stamp_events
         where tenant_id = $1 and employee_id = $2 and kind = 'clock_out'
           and occurred_at = '2026-08-10T14:00:00.000Z'`,
        [TENANT, emp],
      ),
    ).then((r) => r.rows[0].id as string);
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source, corrects_event_id, correction_reason)
         values ($1, $2, 'clock_out', '2026-08-10T16:00:00.000Z', 'web', $3, 'Genehmigte Korrektur: Ende 18:00 statt 16:00 lokal')`,
        [TENANT, emp, original],
      ),
    );
    const after = await asTenant(() => exportService.runPayroll('2026-08-01', '2026-08-31'));
    expect(after.content).toBe(before.content);
    expect(after.checksum).toBe(before.checksum);
  });
});
