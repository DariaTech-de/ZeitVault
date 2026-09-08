import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConflictException } from '@nestjs/common';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { GeofenceService } from '../src/geofence/geofence.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PeriodService } from '../src/period/period.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { StampingService } from '../src/stamping/stamping.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// F-03: Harter Cut-off / Monatsfreeze mit Freigabekette MA -> FK -> HR.
// AK: Nach Freeze sind Zeiteintraege des Zeitraums nicht mehr aenderbar -
// auf DB-EBENE (Trigger), nicht nur in der Oberflaeche (ADR-0020).
const stamp = Date.now();
const TENANT = `itest-per-${stamp}`;

let pool: Pool;
let periods: PeriodService;
let stamping: StampingService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const rules = new RuleResolutionService(db, tenantContext);
  periods = new PeriodService(db, tenantContext, auditStub, workLocations, rules);
  const geofence = new GeofenceService(db, tenantContext, auditStub);
  const notifications = new NotificationsService(db, tenantContext);
  stamping = new StampingService(db, tenantContext, auditStub, geofence, workLocations, rules, notifications);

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
  return tenantContext.run({ tenantId: TENANT, userId: 'itest-hr', roles: ['admin'] }, fn);
}

async function makeEmployee(pn: string): Promise<string> {
  return withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name)
       values ($1, $2, $3) returning id`,
      [TENANT, pn, `Periode ${pn}`],
    ),
  ).then((r) => r.rows[0].id as string);
}

async function insertStamps(
  employeeId: string,
  pairs: ReadonlyArray<readonly [string, string]>,
): Promise<void> {
  for (const [inAt, outAt] of pairs) {
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', $3, 'web'), ($1, $2, 'clock_out', $4, 'web')`,
        [TENANT, employeeId, inAt, outAt],
      ),
    );
  }
}

describe('F-03: Freigabekette MA -> FK -> HR, keine Stufe ueberspringbar', () => {
  it('open -> employee_approved -> manager_approved -> frozen; Direkt-Freeze wird abgewiesen', async () => {
    const emp = await makeEmployee('PER-1001');
    await insertStamps(emp, [['2026-04-07T06:00:00.000Z', '2026-04-07T14:00:00.000Z']]);

    // Freeze ohne vorherige Stufen: 409.
    await expect(asTenant(() => periods.freeze('2026-04'))).rejects.toThrow(ConflictException);

    await asTenant(() => periods.approveEmployee('2026-04'));
    // Stufe erneut/uebersprungen: manager fehlt noch.
    await expect(asTenant(() => periods.freeze('2026-04'))).rejects.toThrow(ConflictException);

    await asTenant(() => periods.approveManager('2026-04'));
    const frozen = await asTenant(() => periods.freeze('2026-04'));
    expect(frozen.status).toBe('frozen');
    expect(frozen.frozenAt).not.toBeNull();
    expect(frozen.frozenBy).toBe('itest-hr');

    const listed = await asTenant(() => periods.list());
    expect(listed.find((p) => p.period === '2026-04')?.status).toBe('frozen');
  });
});

describe('F-03 AK: Nach Freeze sind Zeiteintraege des Zeitraums auf DB-EBENE gesperrt', () => {
  it('direkter SQL-INSERT in die eingefrorene Periode scheitert am Trigger', async () => {
    const emp = await makeEmployee('PER-1002');
    await expect(
      withTenant(pool, TENANT, (c) =>
        c.query(
          `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
           values ($1, $2, 'clock_in', '2026-04-10T06:00:00.000Z', 'web')`,
          [TENANT, emp],
        ),
      ),
    ).rejects.toThrow(/eingefroren|frozen/i);
  });

  it('stamp() in die eingefrorene Periode liefert einen klaren 409 (lokale Monatspruefung)', async () => {
    const emp = await makeEmployee('PER-1005');
    await expect(
      asTenant(() =>
        stamping.stamp({
          employeeId: emp,
          kind: 'clock_in',
          source: 'web',
          occurredAt: '2026-04-15T06:00:00.000Z',
          reason: 'Nacherfassung Testschicht',
        }),
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('der Korrekturweg (correction_reason) bleibt als einziger Pfad offen (F-04-Basis)', async () => {
    const emp = await makeEmployee('PER-1003');
    const inserted = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source, correction_reason)
         values ($1, $2, 'clock_in', '2026-04-10T06:00:00.000Z', 'web', 'Genehmigter Nachtrag: vergessene Schicht')
         returning id`,
        [TENANT, emp],
      ),
    );
    expect(inserted.rowCount).toBe(1);
  });

  it('eine eingefrorene Periode ist selbst unveraenderlich (kein Unfreeze)', async () => {
    await expect(
      withTenant(pool, TENANT, (c) =>
        c.query(
          `update payroll_periods set status = 'open' where tenant_id = $1 and period = '2026-04'`,
          [TENANT],
        ),
      ),
    ).rejects.toThrow(/eingefroren|frozen/i);
  });
});

describe('E-09: offene Antraege blockieren den Freeze oder erzwingen eine dokumentierte Entscheidung', () => {
  it('offener Anpassungsantrag in der Periode -> Freeze 409; mit dokumentierter Entscheidung -> eingefroren', async () => {
    const emp = await makeEmployee('PER-2001');
    await insertStamps(emp, [['2026-06-08T06:00:00.000Z', '2026-06-08T14:00:00.000Z']]);
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_correction_requests
           (tenant_id, employee_id, kind, proposed_kind, proposed_occurred_at, reason)
         values ($1, $2, 'add', 'clock_out', '2026-06-09T15:00:00.000Z', 'Ausstempeln vergessen')`,
        [TENANT, emp],
      ),
    );
    await asTenant(() => periods.approveEmployee('2026-06'));
    await asTenant(() => periods.approveManager('2026-06'));

    await expect(asTenant(() => periods.freeze('2026-06'))).rejects.toThrow(/offene/i);

    const frozen = await asTenant(() =>
      periods.freeze('2026-06', 'Antrag PER-2001 wird im Folgemonat als Retro-Korrektur verarbeitet (HR-Entscheid).'),
    );
    expect(frozen.status).toBe('frozen');
    expect(frozen.openItemsDecision).toContain('Retro-Korrektur');
  });

  it('offener Abwesenheitsantrag im Zeitraum blockiert ebenfalls', async () => {
    const emp = await makeEmployee('PER-2002');
    await insertStamps(emp, [['2026-07-06T06:00:00.000Z', '2026-07-06T14:00:00.000Z']]);
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into absence_requests (tenant_id, employee_id, type, from_date, to_date, status)
         values ($1, $2, 'vacation', '2026-07-20', '2026-07-24', 'requested')`,
        [TENANT, emp],
      ),
    );
    await asTenant(() => periods.approveEmployee('2026-07'));
    await asTenant(() => periods.approveManager('2026-07'));
    await expect(asTenant(() => periods.freeze('2026-07'))).rejects.toThrow(/offene/i);
  });
});

describe('ADR-0019/ADR-0020: unaufgeloeste Schichten blockieren den Freeze', () => {
  it('Periode mit unaufgeloester Schicht kann nicht eingefroren werden', async () => {
    const emp = await makeEmployee('PER-1004');
    // clock_in ohne Ende, danach neue Schicht -> Vorschicht unresolved.
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', '2026-05-05T06:00:00.000Z', 'web'),
                ($1, $2, 'clock_in', '2026-05-06T06:00:00.000Z', 'web'),
                ($1, $2, 'clock_out', '2026-05-06T14:00:00.000Z', 'web')`,
        [TENANT, emp],
      ),
    );
    await asTenant(() => periods.approveEmployee('2026-05'));
    await asTenant(() => periods.approveManager('2026-05'));
    await expect(asTenant(() => periods.freeze('2026-05'))).rejects.toThrow(/unaufgel/i);
  });
});
