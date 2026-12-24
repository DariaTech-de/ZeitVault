import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ScimService } from '../src/scim/scim.service';
import { makePool, runMigrations, withTenant } from './db';

// J-03: SCIM-2.0-Provisioning aus Entra ID / AD. Mitarbeitende werden ueber
// SCIM angelegt/aktualisiert; Deaktivierung (active=false) setzt left_at
// (Deprovisionierung) - NIE ein Hard-Delete (Kern-Invariante 4). Der
// SCIM-Client authentifiziert sich mit einem mandantengebundenen
// Bearer-Token (nur als Hash gespeichert, RLS bleibt aktiv).
const stamp = Date.now();
const TENANT = `itest-scim-${stamp}`;
const OTHER = `itest-scim-b-${stamp}`;

let pool: Pool;
let scim: ScimService;
let tenantContext: TenantContextService;

const auditEvents: Array<{ action: string; payload?: unknown }> = [];
const auditRecorder = {
  append: async (e: { action: string; payload?: unknown }) => {
    auditEvents.push(e);
  },
} as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  scim = new ScimService(db, tenantContext, auditRecorder);
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest-admin', roles: ['admin'] }, fn);
}

describe('J-03: SCIM-Token (mandantengebunden, nur Hash gespeichert)', () => {
  it('erzeugt ein Token, verifiziert es und bindet es an den Mandanten', async () => {
    const { token } = await asTenant(() => scim.createToken('Entra ID Produktion'));
    expect(token.startsWith(`zvs1.${TENANT}.`)).toBe(true);
    const resolved = await scim.verifyToken(token);
    expect(resolved).toEqual({ tenantId: TENANT });
    // Klartext steht NICHT in der Datenbank.
    const rows = await withTenant(pool, TENANT, (c) =>
      c.query('select token_hash, label from scim_tokens where tenant_id = $1', [TENANT]),
    );
    expect(rows.rows).toHaveLength(1);
    expect(token.includes(rows.rows[0].token_hash)).toBe(false);
  });

  it('widerrufene und fremde Tokens werden abgewiesen; RLS trennt Mandanten', async () => {
    expect(await scim.verifyToken(`zvs1.${TENANT}.falsches-geheimnis`)).toBeNull();
    const { token, id } = await asTenant(() => scim.createToken('Testzugang'));
    await asTenant(() => scim.revokeToken(id));
    expect(await scim.verifyToken(token)).toBeNull();
    // Cross-Tenant: anderer Mandant sieht die Token-Zeilen nicht (RLS).
    const foreign = await withTenant(pool, OTHER, (c) =>
      c.query('select count(*)::int as n from scim_tokens'),
    );
    expect(foreign.rows[0].n).toBe(0);
  });
});

describe('J-03: SCIM-Users (Provisionierung, Korrelation, Deprovisionierung)', () => {
  let scimId: string;

  it('POST Users legt einen Mitarbeitenden an (employeeNumber ist Pflicht)', async () => {
    const created = await asTenant(() =>
      scim.createUser({
        userName: 'anna.beispiel@firma.example',
        displayName: 'Anna Beispiel',
        externalId: 'entra-obj-123',
        active: true,
        employeeNumber: 'SCIM-1001',
      }),
    );
    scimId = created.id;
    expect(created.userName).toBe('anna.beispiel@firma.example');
    expect(created.active).toBe(true);
    const row = await withTenant(pool, TENANT, (c) =>
      c.query('select personnel_number, display_name, external_id, scim_external_id from employees where id = $1', [scimId]),
    );
    expect(row.rows[0]).toEqual({
      personnel_number: 'SCIM-1001',
      display_name: 'Anna Beispiel',
      external_id: 'anna.beispiel@firma.example',
      scim_external_id: 'entra-obj-123',
    });
    expect(auditEvents.some((e) => e.action === 'employee.create')).toBe(true);
  });

  it('ohne employeeNumber wird abgewiesen (Personalnummer ist Export-Anker)', async () => {
    await expect(
      asTenant(() =>
        scim.createUser({ userName: 'ohne.nummer@firma.example', displayName: 'Ohne Nummer', active: true }),
      ),
    ).rejects.toThrow(/employeeNumber/);
  });

  it('Korrelation: filter userName eq findet den Nutzer', async () => {
    const found = await asTenant(() =>
      scim.listUsers('userName eq "anna.beispiel@firma.example"'),
    );
    expect(found.totalResults).toBe(1);
    expect(found.Resources[0]!.id).toBe(scimId);
    const none = await asTenant(() => scim.listUsers('userName eq "gibtsnicht@firma.example"'));
    expect(none.totalResults).toBe(0);
  });

  it('PATCH active=false deprovisioniert (left_at gesetzt, KEIN Delete); active=true reaktiviert', async () => {
    const off = await asTenant(() =>
      scim.patchUser(scimId, [{ op: 'Replace', path: 'active', value: false }]),
    );
    expect(off.active).toBe(false);
    const row = await withTenant(pool, TENANT, (c) =>
      c.query('select left_at from employees where id = $1', [scimId]),
    );
    expect(row.rows[0].left_at).not.toBeNull();
    expect(auditEvents.some((e) => e.action === 'employee.update')).toBe(true);

    const on = await asTenant(() =>
      scim.patchUser(scimId, [{ op: 'Replace', path: 'active', value: true }]),
    );
    expect(on.active).toBe(true);
    const row2 = await withTenant(pool, TENANT, (c) =>
      c.query('select left_at from employees where id = $1', [scimId]),
    );
    expect(row2.rows[0].left_at).toBeNull();
  });

  it('DELETE deaktiviert nur - der Datensatz bleibt (Aufbewahrung, Kern-Invariante 4)', async () => {
    await asTenant(() => scim.deleteUser(scimId));
    const row = await withTenant(pool, TENANT, (c) =>
      c.query('select left_at from employees where id = $1', [scimId]),
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0].left_at).not.toBeNull();
  });
});
