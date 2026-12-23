import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { postAccountTransactionSchema } from '@zeitvault/types';
import type { AuditClient } from '../src/audit/audit.client';
import { AccountsService } from '../src/accounts/accounts.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { makePool, runMigrations } from './db';

// D-04: Jede Kontobewegung ist bis auf ihren Ursprung rueckverfolgbar -
// source_type/source_id sind beim Buchen PFLICHT und erscheinen im
// Kontoauszug.
const stamp = Date.now();
const TENANT = `itest-acc-src-${stamp}`;
const EMP = '00000000-0000-4000-8000-00000000a001';

let pool: Pool;
let accounts: AccountsService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const rules = new RuleResolutionService(db, tenantContext);
  accounts = new AccountsService(db, tenantContext, auditStub, rules);
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('D-04: Herkunft jeder Kontobewegung', () => {
  it('Buchung traegt source_type/source_id; der Kontoauszug zeigt die Herkunft', async () => {
    await asTenant(() =>
      accounts.post({
        employeeId: EMP,
        account: 'overtime',
        amount: 90,
        effectiveDate: '2026-06-01',
        reason: 'Mehrarbeit KW 23',
        sourceType: 'stamp_event',
        sourceId: '11111111-1111-4111-8111-111111111111',
      }),
    );
    const lines = await asTenant(() => accounts.statement(EMP, 'overtime'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      amount: 90,
      sourceType: 'stamp_event',
      sourceId: '11111111-1111-4111-8111-111111111111',
      runningBalance: 90,
    });
  });

  it('eine Buchung ohne Herkunft wird vom Schema abgewiesen', () => {
    const result = postAccountTransactionSchema.safeParse({
      employeeId: EMP,
      account: 'overtime',
      amount: 10,
      effectiveDate: '2026-06-01',
    });
    expect(result.success).toBe(false);
  });
});
