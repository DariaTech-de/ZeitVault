import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AppendAuditEvent } from '@zeitvault/types';
import { AuditClient } from '../src/audit/audit.client';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { makePool, runMigrations, withTenant } from './db';

// ADR-0021 (findings Nr. 10/17): AuditEvents duerfen bei Ledger-Stoerung
// weder verloren gehen noch Nutzeraktionen abbrechen. append() schreibt
// DURABEL in die audit_outbox; das Relay versendet in seq-Reihenfolge und
// liefert nach einer Stoerung nach.
const stamp = Date.now();
const TENANT = `itest-outbox-${stamp}`;
const TENANT_B = `itest-outbox-b-${stamp}`;

let pool: Pool;
let db: Database;
let client: AuditClient;
let server: Server;
let serverUrl: string;
const allReceived: AppendAuditEvent[] = [];
// Nur die Ereignisse DIESES Laufs: das Relay ist mandantenuebergreifend und
// koennte liegengebliebene Zeilen aelterer Testlaeufe nachliefern.
const received = {
  map<T>(fn: (e: AppendAuditEvent) => T): T[] {
    return allReceived.filter((e) => e.tenantId === TENANT).map(fn);
  },
};

function makeEvent(subjectId: string): AppendAuditEvent {
  return {
    tenantId: TENANT,
    action: 'period.freeze',
    actorId: 'itest-hr',
    subjectType: 'payroll_period',
    subjectId,
    payload: { period: '2026-10' },
  };
}

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  db = drizzle(pool, { schema }) as unknown as Database;
  client = new AuditClient(db);

  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      allReceived.push(JSON.parse(body) as AppendAuditEvent);
      res.statusCode = 201;
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  serverUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

describe('ADR-0021: durable Outbox statt stiller Audit-Luecke', () => {
  it('Ledger nicht erreichbar: append() wirft NICHT, das Ereignis liegt durabel in der Outbox', async () => {
    process.env.LEDGER_URL = 'http://127.0.0.1:1'; // nichts lauscht hier
    await expect(client.append(makeEvent('evt-a'))).resolves.toBeUndefined();
    await client.append(makeEvent('evt-b'));

    const rows = await withTenant(pool, TENANT, (c) =>
      c.query(
        `select event->>'subjectId' as subject, dispatched_at from audit_outbox
         where tenant_id = $1 order by seq`,
        [TENANT],
      ),
    );
    expect(rows.rows.map((r) => r.subject)).toEqual(['evt-a', 'evt-b']);
    expect(rows.rows.every((r) => r.dispatched_at === null)).toBe(true);
  });

  it('Relay liefert nach der Stoerung in seq-Reihenfolge nach und markiert den Versand', async () => {
    process.env.LEDGER_URL = serverUrl;
    const sent = await client.drainOnce();
    expect(sent).toBeGreaterThanOrEqual(2);
    expect(received.map((e) => e.subjectId)).toEqual(['evt-a', 'evt-b']);

    const open = await withTenant(pool, TENANT, (c) =>
      c.query(`select 1 from audit_outbox where tenant_id = $1 and dispatched_at is null`, [TENANT]),
    );
    expect(open.rowCount).toBe(0);
  });

  it('erreichbarer Ledger: append() versendet sofort (Best-Effort), Outbox bleibt leer offen', async () => {
    process.env.LEDGER_URL = serverUrl;
    await client.append(makeEvent('evt-c'));
    expect(received.map((e) => e.subjectId)).toContain('evt-c');
    const open = await withTenant(pool, TENANT, (c) =>
      c.query(`select 1 from audit_outbox where tenant_id = $1 and dispatched_at is null`, [TENANT]),
    );
    expect(open.rowCount).toBe(0);
  });

  it('Transaktionskopplung: append(event, tx) ist atomar mit der Geschaeftstransaktion', async () => {
    process.env.LEDGER_URL = serverUrl;
    // Rollback: Outbox-Zeile verschwindet mit der Transaktion.
    await db
      .transaction(async (tx) => {
        await tx.execute(
          (await import('drizzle-orm')).sql`select set_config('app.tenant_id', ${TENANT}, true)`,
        );
        await client.append(makeEvent('evt-rollback'), tx);
        throw new Error('rollback');
      })
      .catch(() => undefined);
    const rolled = await withTenant(pool, TENANT, (c) =>
      c.query(`select 1 from audit_outbox where event->>'subjectId' = 'evt-rollback'`),
    );
    expect(rolled.rowCount).toBe(0);
  });

  it('RLS: Outbox-Zeilen sind mandantengetrennt (ohne Relay-Gate kein Fremdzugriff)', async () => {
    const fromB = await withTenant(pool, TENANT_B, (c) =>
      c.query(`select 1 from audit_outbox`),
    );
    expect(fromB.rowCount).toBe(0);
  });
});
