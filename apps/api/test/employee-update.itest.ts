import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AppendAuditEvent } from '@zeitvault/types';
import type { AuditClient } from '../src/audit/audit.client';
import { AdminService } from '../src/admin/admin.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import type { LicensingService } from '../src/licensing/licensing.service';
import { makePool, runMigrations, withTenant } from './db';

// G-01-Rest: Aenderungen lohnrelevanter Stammdaten laufen ueber einen
// auditierten Update-Pfad mit ALT->NEU-Diff im Event-Payload - nicht nur
// "neuer Wert". Unveraenderte Felder erscheinen nicht im Diff.
const stamp = Date.now();
const TENANT = `itest-empupd-${stamp}`;

let pool: Pool;
let admin: AdminService;
let tenantContext: TenantContextService;
let emp: string;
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
  admin = new AdminService(db, tenantContext, {} as unknown as LicensingService, auditRecorder);
  emp = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name, hourly_base_wage_cents)
       values ($1, 'UPD-1001', 'Alt Name', 2500) returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest-hr', roles: ['admin'] }, fn);
}

describe('G-01: Stammdaten-Update mit alt->neu-Diff', () => {
  it('Grundlohn-/Namensaenderung wird mit Diff auditiert; Unveraendertes fehlt im Diff', async () => {
    const row = await asTenant(() =>
      admin.updateEmployee(emp, { displayName: 'Neu Name', hourlyBaseWageCents: 3100 }),
    );
    expect(row.displayName).toBe('Neu Name');
    expect(row.hourlyBaseWageCents).toBe(3100);

    const audit = auditEvents.find((e) => e.action === 'employee.update' && e.subjectId === emp);
    expect(audit).toBeDefined();
    const changed = audit!.payload!.changed as Record<string, { old: unknown; new: unknown }>;
    expect(changed.hourlyBaseWageCents).toEqual({ old: 2500, new: 3100 });
    expect(changed.displayName).toEqual({ old: 'Alt Name', new: 'Neu Name' });
    expect(changed.nightWorker).toBeUndefined();
    expect(changed.birthDate).toBeUndefined();
  });

  it('Aenderung ohne Wertaenderung erzeugt KEIN AuditEvent (kein Rauschen)', async () => {
    const before = auditEvents.length;
    await asTenant(() => admin.updateEmployee(emp, { displayName: 'Neu Name' }));
    expect(auditEvents.length).toBe(before);
  });

  it('unbekannter Mitarbeitender wird abgewiesen', async () => {
    await expect(
      asTenant(() =>
        admin.updateEmployee('00000000-0000-4000-8000-0000000000aa', { displayName: 'X' }),
      ),
    ).rejects.toThrow();
  });
});
