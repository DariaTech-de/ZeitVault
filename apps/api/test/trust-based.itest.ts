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
import { WorkTimeService } from '../src/work-time/work-time.service';
import { makePool, runMigrations, withTenant } from './db';

// A-07: Vertrauensarbeitszeit bleibt als Modell moeglich. Zeitmodell
// `trust_based`: KEINE Sollzeit-Pruefung (keine Soll-/Abweichungswerte im
// Stundenzettel), aber die ArbZG-Pruefung (B-01..B-06) laeuft unveraendert.
const stamp = Date.now();
const TENANT = `itest-trust-${stamp}`;

let pool: Pool;
let reporting: ReportingService;
let workTime: WorkTimeService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const rules = new RuleResolutionService(db, tenantContext);
  reporting = new ReportingService(db, tenantContext, workLocations, rules);
  workTime = new WorkTimeService(db, tenantContext, auditStub);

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

async function makeEmployee(pn: string, modelId: string): Promise<string> {
  return withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name, work_time_model_id)
       values ($1, $2, $3, $4) returning id`,
      [TENANT, pn, `Modell ${pn}`, modelId],
    ),
  ).then((r) => r.rows[0].id as string);
}

// Dienstag 06:00-17:30 UTC ohne Pause: > 10 h Arbeit -> ArbZG-Befunde sicher.
async function stampLongDay(emp: string): Promise<void> {
  await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
       values ($1, $2, 'clock_in', '2026-10-06T06:00:00Z', 'web'),
              ($1, $2, 'clock_out', '2026-10-06T17:30:00Z', 'web')`,
      [TENANT, emp],
    ),
  );
}

describe('A-07: Vertrauensarbeitszeit', () => {
  it('normales Modell: Soll und Abweichung im Stundenzettel, ArbZG-Befunde laufen', async () => {
    const model = await asTenant(() =>
      workTime.create({
        name: 'Vollzeit 40h',
        validFrom: '2026-01-01',
        validTo: null,
        targetMinutesByWeekday: [480, 480, 480, 480, 480, 0, 0],
        trustBased: false,
      }),
    );
    const emp = await makeEmployee('TB-NORM', model.id);
    await stampLongDay(emp);
    const sheet = await asTenant(() => reporting.timesheet(emp, '2026-10-01', '2026-10-31'));
    const day = sheet.days.find((d) => d.date === '2026-10-06');
    expect(day).toBeDefined();
    expect(day!.targetMinutes).toBe(480); // Dienstag
    expect(day!.deviationMinutes).toBe(day!.workedMinutes - 480);
    expect(day!.findings.length).toBeGreaterThan(0);
  });

  it('trust_based: KEINE Sollzeit-Werte, aber identische ArbZG-Befunde', async () => {
    const model = await asTenant(() =>
      workTime.create({
        name: 'Vertrauensarbeitszeit',
        validFrom: '2026-01-01',
        validTo: null,
        targetMinutesByWeekday: [480, 480, 480, 480, 480, 0, 0],
        trustBased: true,
      }),
    );
    const emp = await makeEmployee('TB-TRUST', model.id);
    await stampLongDay(emp);
    const sheet = await asTenant(() => reporting.timesheet(emp, '2026-10-01', '2026-10-31'));
    const day = sheet.days.find((d) => d.date === '2026-10-06');
    expect(day).toBeDefined();
    expect(day!.targetMinutes).toBeNull();
    expect(day!.deviationMinutes).toBeNull();
    expect(day!.findings.map((f) => f.code).sort()).toEqual(
      expect.arrayContaining(['MAX_DAILY_WORKTIME_EXTENDED_EXCEEDED']),
    );
  });

  it('ohne Modellzuordnung bleiben die Felder leer', async () => {
    const emp = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into employees (tenant_id, personnel_number, display_name)
         values ($1, 'TB-NONE', 'Ohne Modell') returning id`,
        [TENANT],
      ),
    ).then((r) => r.rows[0].id as string);
    await stampLongDay(emp);
    const sheet = await asTenant(() => reporting.timesheet(emp, '2026-10-01', '2026-10-31'));
    const day = sheet.days.find((d) => d.date === '2026-10-06');
    expect(day!.targetMinutes).toBeNull();
    expect(day!.deviationMinutes).toBeNull();
  });
});
