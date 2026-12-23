import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AppendAuditEvent } from '@zeitvault/types';
import type { AuditClient } from '../src/audit/audit.client';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { RetentionService } from '../src/retention/retention.service';
import { makePool, runMigrations, withTenant } from './db';

// H-04: DSGVO-Auskunftsersuchen (Art. 15) als Export je Betroffenem auf
// Knopfdruck - alle personenbezogenen Datenarten, Zugriff protokolliert
// (CLAUDE.md Abschnitt 7: jeder lesende Zugriff auf personenbezogene Daten).
const stamp = Date.now();
const TENANT = `itest-gdpr-${stamp}`;

let pool: Pool;
let retention: RetentionService;
let tenantContext: TenantContextService;
const auditEvents: AppendAuditEvent[] = [];

const auditRecorder = {
  append: async (event: AppendAuditEvent) => {
    auditEvents.push(event);
  },
} as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  retention = new RetentionService(db, tenantContext, auditRecorder);
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest-dpo', roles: ['admin'] }, fn);
}

describe('H-04: Art.-15-Auskunftsexport', () => {
  it('liefert alle Datenarten des Betroffenen und protokolliert den Zugriff', async () => {
    const emp = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into employees (tenant_id, personnel_number, display_name, birth_date, hired_at)
         values ($1, 'GD-1001', 'Auskunft Probe', '1990-04-12', '2020-01-01') returning id`,
        [TENANT],
      ),
    ).then((r) => r.rows[0].id as string);
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', '2026-11-02T07:00:00Z', 'web'),
                ($1, $2, 'clock_out', '2026-11-02T15:00:00Z', 'web')`,
        [TENANT, emp],
      ),
    );
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into absence_requests (tenant_id, employee_id, type, from_date, to_date, status)
         values ($1, $2, 'vacation', '2026-11-16', '2026-11-20', 'approved')`,
        [TENANT, emp],
      ),
    );

    const result = await asTenant(() => retention.gdprExport(emp));
    expect(result.employee).toMatchObject({
      personnelNumber: 'GD-1001',
      displayName: 'Auskunft Probe',
      birthDate: '1990-04-12',
    });
    expect(result.records.stampEvents).toHaveLength(2);
    expect(result.records.absenceRequests).toHaveLength(1);
    expect(result.exportedAt).toBeTruthy();

    const audit = auditEvents.find(
      (e) => e.action === 'gdpr.export' && e.subjectId === emp,
    );
    expect(audit).toBeDefined();
    expect(audit!.tenantId).toBe(TENANT);
  });

  it('unbekannter Betroffener wird abgewiesen', async () => {
    await expect(
      asTenant(() => retention.gdprExport('00000000-0000-4000-8000-0000000000ff')),
    ).rejects.toThrow();
  });
});
