import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AdminService } from '../src/admin/admin.service';
import type { LicensingService } from '../src/licensing/licensing.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ReportingService } from '../src/reporting/reporting.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// H-03: Betriebsrats-Sicht auf Verstoesse - AGGREGIERT (Zuschnitt a):
// Verstosszahlen je Organisationseinheit und Verstossart, OHNE
// Einzelleistungsdaten (keine Namen, keine Tage, keine Stundenzettel).
// k-Anonymitaet wie H-01: Zeilen einer Orgeinheit erscheinen nur, wenn die
// Einheit mindestens K Mitglieder hat; kleinere Einheiten fliessen nur in
// die Gesamtzeile des Mandanten ein.
const stamp = Date.now();
const TENANT = `itest-wc-${stamp}`;

let pool: Pool;
let reporting: ReportingService;
let admin: AdminService;
let tenantContext: TenantContextService;
let unitA: string;
let unitB: string;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const resolution = new RuleResolutionService(db, tenantContext);
  reporting = new ReportingService(db, tenantContext, workLocations, resolution);
  admin = new AdminService(db, tenantContext, {} as unknown as LicensingService, auditStub);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  unitA = (await asTenant(() => admin.createOrgUnit({ name: 'Fertigung' }))).id;
  unitB = (await asTenant(() => admin.createOrgUnit({ name: 'Stab' }))).id;

  // Fertigung: 5 Mitglieder (k erfuellt), eines mit Verstoss.
  const fertigung: string[] = [];
  for (let i = 1; i <= 5; i++) fertigung.push(await makeEmployee(`WC-100${i}`));
  for (const id of fertigung) await asTenant(() => admin.assignOrgUnit(id, unitA));
  // Stab: 1 Mitglied (k NICHT erfuellt), ebenfalls mit Verstoss.
  const stab = await makeEmployee('WC-2001');
  await asTenant(() => admin.assignOrgUnit(stab, unitB));

  // Je eine 12,5-h-Schicht (>10 h, Pausenverstoss) fuer WC-1001 und WC-2001.
  for (const emp of [fertigung[0]!, stab]) {
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', '2026-10-06T05:00:00Z', 'web'),
                ($1, $2, 'clock_out', '2026-10-06T17:30:00Z', 'web')`,
        [TENANT, emp],
      ),
    );
  }
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['works_council'] }, fn);
}

async function makeEmployee(pn: string): Promise<string> {
  return withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name)
       values ($1, $2, $3) returning id`,
      [TENANT, pn, `Person ${pn}`],
    ),
  ).then((r) => r.rows[0].id as string);
}

describe('H-03: aggregierter Verstossbericht fuer den Betriebsrat', () => {
  it('liefert Zahlen je Orgeinheit/Code - ohne jeden Personenbezug', async () => {
    const summary = await asTenant(() =>
      reporting.violationsSummary('2026-10-01', '2026-10-31'),
    );
    expect(summary.kAnonymity).toBe(5);
    expect(summary.totalEmployees).toBe(6);
    const codes = new Set(summary.rows.map((r) => r.code));
    expect(codes.has('MAX_DAILY_WORKTIME_EXTENDED_EXCEEDED')).toBe(true);
    // Kein Feld des Ergebnisses traegt Mitarbeiter-IDs, Namen oder Daten.
    for (const row of summary.rows) {
      expect(Object.keys(row).sort()).toEqual([
        'affectedEmployees',
        'code',
        'findingCount',
        'orgUnitId',
        'orgUnitName',
        'severity',
      ]);
    }
  });

  it('Orgeinheit mit k>=5 erscheint; kleinere Einheit nur in der Gesamtzeile', async () => {
    const summary = await asTenant(() =>
      reporting.violationsSummary('2026-10-01', '2026-10-31'),
    );
    const maxDaily = summary.rows.filter(
      (r) => r.code === 'MAX_DAILY_WORKTIME_EXTENDED_EXCEEDED',
    );
    const unitRowA = maxDaily.find((r) => r.orgUnitId === unitA);
    expect(unitRowA).toMatchObject({ orgUnitName: 'Fertigung', affectedEmployees: 1 });
    // Stab (1 Mitglied) darf NICHT als eigene Zeile erscheinen.
    expect(summary.rows.some((r) => r.orgUnitId === unitB)).toBe(false);
    // Gesamtzeile des Mandanten enthaelt BEIDE Betroffenen.
    const total = maxDaily.find((r) => r.orgUnitId === null);
    expect(total).toMatchObject({ orgUnitName: null, affectedEmployees: 2 });
  });
});
