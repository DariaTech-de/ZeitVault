import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ExportService } from '../src/export/export.service';
import { PayrollMappingService } from '../src/export/payroll-mapping.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// E-08: Kug-Nachweis - Soll-/Ist-Stunden je Mitarbeitendem und Monat als
// exportierbarer Nachweis. BEWUSST ohne eigene Kug-Berechnung: welcher
// Ausfall kurzarbeitsbedingt ist, entscheidet das Antragsverfahren; der
// Nachweis weist Soll (Arbeitszeitmodell), Ist (stamp_events) und
// Abwesenheitstage nach Art getrennt aus.
const stamp = Date.now();
const TENANT = `itest-kug-${stamp}`;

let pool: Pool;
let exportService: ExportService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const resolution = new RuleResolutionService(db, tenantContext);
  const mappings = new PayrollMappingService(db, tenantContext, auditStub);
  exportService = new ExportService(db, tenantContext, auditStub, workLocations, resolution, mappings);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Berlin',
      countryCode: 'DE',
      stateCode: 'BE',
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

async function createModel(name: string, trustBased: boolean): Promise<string> {
  const r = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into work_time_models (tenant_id, name, valid_from, target_minutes, trust_based)
       values ($1, $2, '2026-01-01', '{480,480,480,480,480,0,0}', $3) returning id`,
      [TENANT, name, trustBased],
    ),
  );
  return r.rows[0].id as string;
}

async function createEmployee(pn: string, modelId: string | null): Promise<string> {
  const r = await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name, work_time_model_id)
       values ($1, $2, $2, $3) returning id`,
      [TENANT, pn, modelId],
    ),
  );
  return r.rows[0].id as string;
}

async function shift(employeeId: string, day: string, hours: number): Promise<void> {
  await withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
       values ($1, $2, 'clock_in', $3, 'web'), ($1, $2, 'clock_out', $4, 'web')`,
      [TENANT, employeeId, `${day}T06:00:00Z`, `${day}T${String(6 + hours).padStart(2, '0')}:00:00Z`],
    ),
  );
}

describe('E-08: Kug-Nachweis (Soll/Ist je Monat)', () => {
  it('weist Soll aus dem Arbeitszeitmodell, Ist und Abwesenheitstage je Art aus', async () => {
    const model = await createModel('Vollzeit 40h', false);
    const emp = await createEmployee('KUG-1001', model);
    // Ist: 2 x 8 h im November 2026.
    await shift(emp, '2026-11-10', 8);
    await shift(emp, '2026-11-11', 8);
    // Genehmigte Abwesenheiten: 2 Urlaubstage (Do+Fr), 1 Kranktag (Mo).
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into absence_requests (tenant_id, employee_id, type, from_date, to_date, status)
         values ($1, $2, 'vacation', '2026-11-12', '2026-11-13', 'approved'),
                ($1, $2, 'sick', '2026-11-16', '2026-11-16', 'approved')`,
        [TENANT, emp],
      ),
    );

    const result = await asTenant(() => exportService.runKugEvidence('2026-11'));
    expect(result.kind).toBe('kug_evidence');
    const header = result.content.split('\n')[0];
    expect(header).toBe(
      'personnel_number,target_minutes,actual_minutes,difference_minutes,vacation_days,sick_days,other_paid_absence_days,unpaid_absence_days',
    );
    const line = result.content.split('\n').find((l) => l.startsWith('KUG-1001'));
    // November 2026 hat 21 Arbeitstage Mo-Fr: Soll = 21 x 480 = 10080.
    expect(line).toBe('KUG-1001,10080,960,9120,2,1,0,0');
  });

  it('Vertrauensarbeitszeit: Soll und Differenz bleiben leer, Ist wird ausgewiesen', async () => {
    const model = await createModel('Vertrauensarbeitszeit', true);
    const emp = await createEmployee('KUG-1002', model);
    await shift(emp, '2026-11-10', 4);
    const result = await asTenant(() => exportService.runKugEvidence('2026-11'));
    const line = result.content.split('\n').find((l) => l.startsWith('KUG-1002'));
    expect(line).toBe('KUG-1002,,240,,0,0,0,0');
  });

  it('der Lauf ist als unveraenderlicher ExportJob mit Pruefsumme protokolliert', async () => {
    const result = await asTenant(() => exportService.runKugEvidence('2026-11'));
    const job = await withTenant(pool, TENANT, (c) =>
      c.query('select kind, checksum, content from export_jobs where id = $1', [result.jobId]),
    );
    expect(job.rows[0].kind).toBe('kug_evidence');
    expect(job.rows[0].checksum).toBe(result.checksum);
    expect(job.rows[0].content).toBe(result.content);
  });
});
