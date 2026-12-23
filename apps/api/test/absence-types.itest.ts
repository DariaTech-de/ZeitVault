import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AbsencePolicyService } from '../src/absence/absence-policy.service';
import { AbsenceService } from '../src/absence/absence.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ExportService } from '../src/export/export.service';
import { PayrollMappingService } from '../src/export/payroll-mapping.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// E-07: Mutterschutz, Elternzeit, Pflegezeit, Beschaeftigungsverbot als
// eigene Abwesenheitsarten mit konfigurierbaren Flags
// reduces_vacation / paid / sv_relevant - inkl. Wirkung auf die
// Entgeltfortzahlung im Lohnexport (unbezahlte Arten erzeugen keine Zeile).
const stamp = Date.now();
const TENANT = `itest-abt-${stamp}`;
const TENANT_B = `itest-abt-b-${stamp}`;

let pool: Pool;
let absence: AbsenceService;
let policies: AbsencePolicyService;
let exportService: ExportService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const rules = new RuleResolutionService(db, tenantContext);
  const mappings = new PayrollMappingService(db, tenantContext, auditStub);
  absence = new AbsenceService(db, tenantContext, auditStub);
  policies = new AbsencePolicyService(db, tenantContext, auditStub);
  exportService = new ExportService(db, tenantContext, auditStub, workLocations, rules, mappings);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  await asTenant(() => mappings.set({ category: 'special', lohnart: '300' }));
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
      [TENANT, pn, `Abwesenheit ${pn}`],
    ),
  ).then((r) => r.rows[0].id as string);
}

describe('E-07: Arten + Flags', () => {
  it('Defaults: Elternzeit kuerzt den Urlaub und ist unbezahlt; Mutterschutz kuerzt nicht', async () => {
    const list = await asTenant(() => policies.list());
    const byType = new Map(list.map((p) => [p.type, p]));
    expect(byType.get('parental_leave')).toMatchObject({
      reducesVacation: true,
      paid: false,
      svRelevant: false,
      source: 'default',
    });
    expect(byType.get('maternity_protection')).toMatchObject({
      reducesVacation: false,
      paid: true,
      source: 'default',
    });
    expect(list).toHaveLength(7);
  });

  it('Mandanten-Override ist persistiert und gewinnt gegen den Default', async () => {
    await asTenant(() =>
      policies.set({ type: 'care_leave', reducesVacation: false, paid: true, svRelevant: true }),
    );
    const list = await asTenant(() => policies.list());
    expect(list.find((p) => p.type === 'care_leave')).toMatchObject({
      paid: true,
      reducesVacation: false,
      source: 'tenant',
    });
  });

  it('neue Arten sind beantrag- und genehmigbar', async () => {
    const emp = await makeEmployee('AB-1001');
    const req = await asTenant(() =>
      absence.createRequest({
        employeeId: emp,
        type: 'maternity_protection',
        from: '2026-09-01',
        to: '2026-09-05',
      }),
    );
    const approved = await asTenant(() => absence.decide({ id: req.id, action: 'approve' }));
    expect(approved.status).toBe('approved');
    expect(approved.type).toBe('maternity_protection');
  });

  it('Entgeltfortzahlung: bezahlte Art erscheint im Lohnexport, unbezahlte nicht', async () => {
    const paidEmp = await makeEmployee('AB-2001');
    const unpaidEmp = await makeEmployee('AB-2002');
    // Mo 05.10. - Fr 09.10.2026 (5 Arbeitstage).
    for (const [emp, type] of [
      [paidEmp, 'employment_ban'],
      [unpaidEmp, 'parental_leave'],
    ] as const) {
      const req = await asTenant(() =>
        absence.createRequest({ employeeId: emp, type, from: '2026-10-05', to: '2026-10-09' }),
      );
      await asTenant(() => absence.decide({ id: req.id, action: 'approve' }));
    }
    const result = await asTenant(() => exportService.runPayroll('2026-10-01', '2026-10-31'));
    expect(result.content).toContain('AB-2001,special,300,,,,5,days');
    expect(result.content).not.toContain('AB-2002');
  });

  it('RLS: Konfigurationen sind mandantengetrennt', async () => {
    const fromB = await withTenant(pool, TENANT_B, (c) =>
      c.query('select 1 from absence_type_configs'),
    );
    expect(fromB.rowCount).toBe(0);
  });
});
