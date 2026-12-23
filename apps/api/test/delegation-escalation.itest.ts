import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AppendAuditEvent } from '@zeitvault/types';
import type { AuditClient } from '../src/audit/audit.client';
import { AbsenceService } from '../src/absence/absence.service';
import { DelegationService } from '../src/absence/delegation.service';
import { EscalationService } from '../src/absence/escalation.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// E-09-Rest: Vertretungsregelung (zeitlich begrenzte Genehmiger-Delegation,
// auditiert) und Eskalation (offene Antraege aelter N Tage sowie
// unaufgeloeste Schichten -> FK-Inbox, dedupliziert, ADR-0019).
const stamp = Date.now();
const TENANT = `itest-deleg-${stamp}`;
const MANAGER = '00000000-0000-4000-8000-00000000aa01';
const DELEGATE = '00000000-0000-4000-8000-00000000aa02';

let pool: Pool;
let absence: AbsenceService;
let delegations: DelegationService;
let escalation: EscalationService;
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
  const workLocations = new WorkLocationService(db, tenantContext, auditRecorder);
  const rules = new RuleResolutionService(db, tenantContext);
  delegations = new DelegationService(db, tenantContext, auditRecorder);
  absence = new AbsenceService(db, tenantContext, auditRecorder, delegations);
  escalation = new EscalationService(db, tenantContext, auditRecorder, workLocations, rules);

  await run(MANAGER, ['manager'], () =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  emp = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name)
       values ($1, 'DEL-1001', 'Delegation Probe') returning id`,
      [TENANT],
    ),
  ).then((r) => r.rows[0].id as string);
});

afterAll(async () => {
  await pool.end();
});

function run<T>(userId: string, roles: string[], fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId, roles }, fn);
}

async function makeRequest(from: string, to: string): Promise<string> {
  const row = await run(emp, ['employee'], () =>
    absence.createRequest({ employeeId: emp, type: 'vacation', from, to }),
  );
  return row.id;
}

describe('E-09: Vertretungsregelung', () => {
  it('ohne Delegation darf ein Mitarbeitender nicht genehmigen', async () => {
    const id = await makeRequest('2027-02-01', '2027-02-05');
    await expect(
      run(DELEGATE, ['employee'], () => absence.decide({ id, action: 'approve' })),
    ).rejects.toThrow();
  });

  it('mit aktiver Delegation darf die Vertretung genehmigen - auditiert mit Vertretungsbezug', async () => {
    const del = await run(MANAGER, ['manager'], () =>
      delegations.create({ delegateId: DELEGATE, validFrom: '2027-01-01', validTo: '2027-12-31' }),
    );
    expect(del.approverId).toBe(MANAGER);
    const id = await makeRequest('2027-03-01', '2027-03-05');
    const now = new Date('2027-02-15T12:00:00Z');
    const row = await run(DELEGATE, ['employee'], () =>
      absence.decide({ id, action: 'approve', now }),
    );
    expect(row.status).toBe('approved');
    const audit = auditEvents.find((e) => e.action === 'absence.approve' && e.subjectId === id);
    expect(audit?.payload?.actedForApproverId).toBe(MANAGER);
  });

  it('ausserhalb des Zeitraums gilt die Delegation nicht', async () => {
    const id = await makeRequest('2028-03-01', '2028-03-05');
    await expect(
      run(DELEGATE, ['employee'], () =>
        absence.decide({ id, action: 'approve', now: new Date('2028-02-01T00:00:00Z') }),
      ),
    ).rejects.toThrow();
  });

  it('widerrufene Delegation gilt nicht mehr - Widerruf ist auditiert', async () => {
    const listed = await run(MANAGER, ['manager'], () => delegations.list());
    const active = listed.find((d) => d.revokedAt === null);
    expect(active).toBeDefined();
    await run(MANAGER, ['manager'], () => delegations.revoke(active!.id));
    const id = await makeRequest('2027-04-01', '2027-04-02');
    await expect(
      run(DELEGATE, ['employee'], () =>
        absence.decide({ id, action: 'approve', now: new Date('2027-02-15T12:00:00Z') }),
      ),
    ).rejects.toThrow();
    expect(auditEvents.some((e) => e.action === 'absence.delegation_revoked')).toBe(true);
  });
});

describe('E-09: Eskalation offener Posten', () => {
  it('offene Antraege aelter als N Tage erzeugen genau EINE FK-Inbox-Warnung', async () => {
    const id = await makeRequest('2027-06-01', '2027-06-05');
    // Antrag rueckdatieren: eingereicht vor 10 Tagen.
    await withTenant(pool, TENANT, (c) =>
      c.query(`update absence_requests set created_at = now() - interval '10 days' where id = $1`, [id]),
    );
    const first = await run(MANAGER, ['admin'], () => escalation.run({ olderThanDays: 7 }));
    expect(first.pendingAbsences).toBe(1);
    const second = await run(MANAGER, ['admin'], () => escalation.run({ olderThanDays: 7 }));
    expect(second.pendingAbsences).toBe(0); // dedupliziert
    const rows = await withTenant(pool, TENANT, (c) =>
      c.query(
        `select * from notifications where tenant_id = $1 and code = 'ABSENCE_PENDING_ESCALATION'`,
        [TENANT],
      ),
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].audience).toBe('manager');
  });

  it('unaufgeloeste Schichten aelter als die Kulanzfrist eskalieren an die FK (ADR-0019)', async () => {
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', now() - interval '20 days', 'web')`,
        [TENANT, emp],
      ),
    );
    const result = await run(MANAGER, ['admin'], () => escalation.run({ olderThanDays: 7 }));
    expect(result.unresolvedShifts).toBe(1);
    const again = await run(MANAGER, ['admin'], () => escalation.run({ olderThanDays: 7 }));
    expect(again.unresolvedShifts).toBe(0);
    const rows = await withTenant(pool, TENANT, (c) =>
      c.query(
        `select * from notifications where tenant_id = $1 and code = 'SHIFT_UNRESOLVED_ESCALATION'`,
        [TENANT],
      ),
    );
    expect(rows.rows).toHaveLength(1);
  });
});
