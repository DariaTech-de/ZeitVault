import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { GeofenceService } from '../src/geofence/geofence.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { ReportingService } from '../src/reporting/reporting.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { StampingService } from '../src/stamping/stamping.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// A-05: Multi-Channel ueber DIESELBE Bewertungslogik - ein Terminal-Eintrag
// und ein Web-Eintrag mit identischen Zeiten erzeugen identische Bewertung
// (TerminalService delegiert an StampingService.stamp mit source 'terminal';
// hier wird die Gleichbehandlung der Quelle im Bewertungspfad bewiesen).
// A-06: Offline-Sync ist konfliktfrei - Doppelerfassung (gleiche
// clientEventId) wird erkannt und erzeugt keine Dubletten.
const stamp = Date.now();
const TENANT = `itest-chan-${stamp}`;

let pool: Pool;
let stamping: StampingService;
let reporting: ReportingService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const geofence = new GeofenceService(db, tenantContext, auditStub);
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const rules = new RuleResolutionService(db, tenantContext);
  const notificationsSvc = new NotificationsService(db, tenantContext);
  stamping = new StampingService(db, tenantContext, auditStub, geofence, workLocations, rules, notificationsSvc);
  reporting = new ReportingService(db, tenantContext, workLocations, rules);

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
      [TENANT, pn, `Kanal ${pn}`],
    ),
  ).then((r) => r.rows[0].id as string);
}

function iso(hoursAgo: number): string {
  return new Date(Date.now() - hoursAgo * 3600_000).toISOString();
}

describe('A-05: Terminal und Web erzeugen identische Bewertung', () => {
  it('identische Zeiten ueber source terminal vs. web -> identische Minuten und Befunde', async () => {
    const webEmp = await makeEmployee('CH-WEB');
    const terminalEmp = await makeEmployee('CH-TERM');
    // Identische Schicht (11,5 h mit nur 15 min Pause -> Befunde erwartet),
    // einmal als Web-, einmal als Terminal-Quelle.
    const plan: Array<{ kind: 'clock_in' | 'break_start' | 'break_end' | 'clock_out'; at: string }> = [
      { kind: 'clock_in', at: iso(13) },
      { kind: 'break_start', at: iso(7) },
      { kind: 'break_end', at: iso(6.75) },
      { kind: 'clock_out', at: iso(1.5) },
    ];
    for (const step of plan) {
      await asTenant(() =>
        stamping.stamp({ employeeId: webEmp, kind: step.kind, source: 'web', occurredAt: step.at }),
      );
      await asTenant(() =>
        stamping.stamp({
          employeeId: terminalEmp,
          kind: step.kind,
          source: 'terminal',
          occurredAt: step.at,
        }),
      );
    }
    const from = iso(40).slice(0, 10);
    const to = new Date().toISOString().slice(0, 10);
    const web = await asTenant(() => reporting.timesheet(webEmp, from, to));
    const term = await asTenant(() => reporting.timesheet(terminalEmp, from, to));
    const strip = (t: typeof web) =>
      t.days.map((d) => ({
        date: d.date,
        workedMinutes: d.workedMinutes,
        breakMinutes: d.breakMinutes,
        findings: d.findings.map((f) => f.code).sort(),
      }));
    expect(strip(term)).toEqual(strip(web));
    expect(strip(web).some((d) => d.findings.length > 0)).toBe(true); // Bewertung lief wirklich
  });
});

describe('A-06: Offline-Sync erkennt Doppelerfassung', () => {
  it('erneuter Sync derselben clientEventIds erzeugt keine Dubletten', async () => {
    const emp = await makeEmployee('CH-SYNC');
    const items = [
      { clientEventId: crypto.randomUUID(), kind: 'clock_in' as const, occurredAt: iso(5) },
      { clientEventId: crypto.randomUUID(), kind: 'clock_out' as const, occurredAt: iso(2) },
    ];
    const first = await asTenant(() => stamping.sync({ employeeId: emp, items }));
    expect(first).toEqual({ accepted: 2, duplicates: 0 });
    // Reconnect: Client sendet alles erneut plus einen neuen Eintrag.
    const second = await asTenant(() =>
      stamping.sync({
        employeeId: emp,
        items: [
          ...items,
          { clientEventId: crypto.randomUUID(), kind: 'clock_in' as const, occurredAt: iso(1) },
        ],
      }),
    );
    expect(second).toEqual({ accepted: 1, duplicates: 2 });
    const rows = await withTenant(pool, TENANT, (c) =>
      c.query(`select id from stamp_events where tenant_id = $1 and employee_id = $2`, [TENANT, emp]),
    );
    expect(rows.rows).toHaveLength(3);
  });
});
