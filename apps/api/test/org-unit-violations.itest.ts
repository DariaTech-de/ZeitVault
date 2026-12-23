import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AdminService } from '../src/admin/admin.service';
import type { LicensingService } from '../src/licensing/licensing.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ReportingService } from '../src/reporting/reporting.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// I-02: ArbZG-Verstossreport pro Zeitraum, ORGANISATIONSEINHEIT und
// VERSTOSSART. Orgeinheiten sind eigene Entitaet (org_units), Mitarbeitende
// sind zugeordnet; der Report filtert nach Einheit und Finding-Code.
const stamp = Date.now();
const TENANT = `itest-org-${stamp}`;

let pool: Pool;
let reporting: ReportingService;
let admin: AdminService;
let tenantContext: TenantContextService;
let unitA: string;
let unitB: string;
let empA: string;
let empB: string;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const resolution = new RuleResolutionService(db, tenantContext);
  reporting = new ReportingService(db, tenantContext, workLocations, resolution);
  const licensingStub = {} as unknown as LicensingService;
  admin = new AdminService(db, tenantContext, licensingStub, auditStub);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  unitA = (await asTenant(() => admin.createOrgUnit({ name: 'Fertigung' }))).id;
  unitB = (await asTenant(() => admin.createOrgUnit({ name: 'Logistik' }))).id;

  empA = await makeEmployee('ORG-1001');
  empB = await makeEmployee('ORG-2001');
  await asTenant(() => admin.assignOrgUnit(empA, unitA));
  await asTenant(() => admin.assignOrgUnit(empB, unitB));

  // Beide ueberschreiten die Hoechstarbeitszeit (>10 h) und verletzen Pausen.
  for (const emp of [empA, empB]) {
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', '2026-10-06T05:00:00Z', 'web'),
                ($1, $2, 'clock_out', '2026-10-06T17:30:00Z', 'web')`,
        [TENANT, emp],
      ),
    );
  }
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

async function makeEmployee(pn: string): Promise<string> {
  return withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name)
       values ($1, $2, $3) returning id`,
      [TENANT, pn, `Einheit ${pn}`],
    ),
  ).then((r) => r.rows[0].id as string);
}

describe('I-02: Verstossreport mit Orgeinheit und Verstossart', () => {
  it('ohne Filter erscheinen beide Mitarbeitende mit Befunden', async () => {
    const entries = await asTenant(() => reporting.violations('2026-10-01', '2026-10-31'));
    expect(entries.some((e) => e.employeeId === empA)).toBe(true);
    expect(entries.some((e) => e.employeeId === empB)).toBe(true);
  });

  it('Filter nach Organisationseinheit liefert nur deren Mitarbeitende', async () => {
    const entries = await asTenant(() =>
      reporting.violations('2026-10-01', '2026-10-31', { orgUnitId: unitA }),
    );
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => e.employeeId === empA)).toBe(true);
  });

  it('Filter nach Verstossart liefert nur Befunde dieses Codes', async () => {
    const entries = await asTenant(() =>
      reporting.violations('2026-10-01', '2026-10-31', { code: 'MAX_DAILY_WORKTIME_EXTENDED_EXCEEDED' }),
    );
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      expect(e.findings.length).toBeGreaterThan(0);
      expect(e.findings.every((f) => f.code === 'MAX_DAILY_WORKTIME_EXTENDED_EXCEEDED')).toBe(true);
    }
  });
});
