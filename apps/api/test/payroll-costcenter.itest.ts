import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AbsencePolicyService } from '../src/absence/absence-policy.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ExportService } from '../src/export/export.service';
import { PayrollMappingService } from '../src/export/payroll-mapping.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// I-03: Kostenstellen-/Kostentraeger-Zuordnung der ARBEITSZEIT. Projekt-
// buchungen ordnen Arbeitsminuten der Projekt-Kostenstelle zu; der Rest der
// gearbeiteten Zeit laeuft auf die Default-Kostenstelle des Mitarbeitenden.
const stamp = Date.now();
const TENANT = `itest-kst-${stamp}`;

let pool: Pool;
let exportService: ExportService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const resolution = new RuleResolutionService(db, tenantContext);
  const mappings = new PayrollMappingService(db, tenantContext, auditStub);
  void AbsencePolicyService;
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
  await asTenant(() => mappings.set({ category: 'work_time', lohnart: '1000' }));
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('I-03: Kostenstellen-Split des Lohnexports', () => {
  it('Projektminuten auf Projekt-KST/KTR, Rest auf Default-KST des Mitarbeitenden', async () => {
    const emp = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into employees (tenant_id, personnel_number, display_name, cost_center)
         values ($1, 'KST-9001', 'Kosten Probe', '100') returning id`,
        [TENANT],
      ),
    ).then((r) => r.rows[0].id as string);
    const project = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into projects (tenant_id, code, name, cost_center, cost_object)
         values ($1, 'P-A', 'Anlage A', '200', 'T1') returning id`,
        [TENANT],
      ),
    ).then((r) => r.rows[0].id as string);
    // 8 h Arbeit am 10.11.2026; 180 min davon auf Projekt A gebucht.
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', '2026-11-10T06:00:00Z', 'web'),
                ($1, $2, 'clock_out', '2026-11-10T14:00:00Z', 'web')`,
        [TENANT, emp],
      ),
    );
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into project_time_entries (tenant_id, employee_id, project_id, work_date, minutes)
         values ($1, $2, $3, '2026-11-10', 180)`,
        [TENANT, emp, project],
      ),
    );

    const result = await asTenant(() => exportService.runPayroll('2026-11-01', '2026-11-30'));
    const lines = result.content.split('\n').filter((l) => l.startsWith('KST-9001'));
    expect(lines).toHaveLength(2);
    // Spalten: personnel,category,lohnart,kostenstelle,kostentraeger,...
    const byKst = new Map(lines.map((l) => [l.split(',')[3], l.split(',')]));
    expect(byKst.get('200')?.[4]).toBe('T1');
    expect(Number(byKst.get('200')?.[6])).toBe(180);
    expect(byKst.get('100')?.[4]).toBe('');
    expect(Number(byKst.get('100')?.[6])).toBe(300); // 480 - 180
  });

  it('ohne Projektbuchung eine Zeile auf der Default-KST; ohne Default leer', async () => {
    const emp = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into employees (tenant_id, personnel_number, display_name)
         values ($1, 'KST-9002', 'Ohne Kostenstelle') returning id`,
        [TENANT],
      ),
    ).then((r) => r.rows[0].id as string);
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', '2026-11-11T06:00:00Z', 'web'),
                ($1, $2, 'clock_out', '2026-11-11T10:00:00Z', 'web')`,
        [TENANT, emp],
      ),
    );
    const result = await asTenant(() => exportService.runPayroll('2026-11-01', '2026-11-30'));
    const lines = result.content.split('\n').filter((l) => l.startsWith('KST-9002'));
    expect(lines).toHaveLength(1);
    const cols = lines[0]!.split(',');
    expect(cols[3]).toBe(''); // keine Kostenstelle
    expect(Number(cols[6])).toBe(240);
  });
});
