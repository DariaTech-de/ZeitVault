import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ReportingService } from '../src/reporting/reporting.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// G-04 (Paragraf 16 Abs. 2 ArbZG / Paragraf 17 MiLoG): Aufzeichnung
// spaetestens 7 Tage nach der Arbeitsleistung. Der Report nennt verspaetete
// Aufzeichnungen (created_at > occurred_at + 7 Tage) und unaufgeloeste
// Schichten aelter als 7 Tage.
const stamp = Date.now();
const TENANT = `itest-gaps-${stamp}`;

let pool: Pool;
let reporting: ReportingService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const resolution = new RuleResolutionService(db, tenantContext);
  reporting = new ReportingService(db, tenantContext, workLocations, resolution);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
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
      [TENANT, pn, `Luecke ${pn}`],
    ),
  ).then((r) => r.rows[0].id as string);
}

describe('G-04: Report Erfassungsluecken > 7 Tage', () => {
  it('verspaetete Aufzeichnung erscheint mit Verzug in Tagen; fristgerechte nicht', async () => {
    const late = await makeEmployee('GAP-1001');
    // Arbeitsleistung 05.10., aufgezeichnet erst am 20.10. (15 Tage Verzug).
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source, created_at)
         values ($1, $2, 'clock_in', '2026-10-05T06:00:00Z', 'web', '2026-10-20T10:00:00Z'),
                ($1, $2, 'clock_out', '2026-10-05T14:00:00Z', 'web', '2026-10-20T10:00:00Z')`,
        [TENANT, late],
      ),
    );
    const timely = await makeEmployee('GAP-1002');
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source, created_at)
         values ($1, $2, 'clock_in', '2026-10-05T06:00:00Z', 'web', '2026-10-06T08:00:00Z'),
                ($1, $2, 'clock_out', '2026-10-05T14:00:00Z', 'web', '2026-10-06T08:00:00Z')`,
        [TENANT, timely],
      ),
    );

    const entries = await asTenant(() => reporting.recordingGaps('2026-10-01', '2026-10-31'));
    const lateEntry = entries.find((e) => e.employeeId === late);
    expect(lateEntry).toMatchObject({ kind: 'late_recording', date: '2026-10-05' });
    expect(lateEntry!.delayDays).toBe(15);
    expect(entries.some((e) => e.employeeId === timely)).toBe(false);
  });

  it('unaufgeloeste Schichten aelter als 7 Tage sind Erfassungsluecken', async () => {
    const emp = await makeEmployee('GAP-2001');
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source, created_at)
         values ($1, $2, 'clock_in', '2026-10-12T06:00:00Z', 'web', '2026-10-12T06:00:00Z')`,
        [TENANT, emp],
      ),
    );
    const entries = await asTenant(() => reporting.recordingGaps('2026-10-01', '2026-10-31'));
    expect(entries.find((e) => e.employeeId === emp)).toMatchObject({
      kind: 'unresolved_shift',
      date: '2026-10-12',
    });
  });
});
