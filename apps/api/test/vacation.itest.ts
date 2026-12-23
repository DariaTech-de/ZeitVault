import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AbsencePolicyService } from '../src/absence/absence-policy.service';
import { AbsenceService } from '../src/absence/absence.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { VacationService } from '../src/vacation/vacation.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// E-01/E-02-API + E-03: Urlaubskonto je Mitarbeitendem und Jahr - Anspruch
// aus der Engine (Verteilung, Zwoelftelung, E-07-Kuerzung), genommene Tage,
// Uebertrag aus dem Vorjahr mit KONFIGURIERBAREM Stichtag (Paragraf 7
// Abs. 3 BUrlG, Default 31.03.).
const stamp = Date.now();
const TENANT = `itest-vac-${stamp}`;

let pool: Pool;
let vacation: VacationService;
let absence: AbsenceService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const policies = new AbsencePolicyService(db, tenantContext, auditStub);
  absence = new AbsenceService(db, tenantContext, auditStub);
  vacation = new VacationService(db, tenantContext, auditStub, workLocations, policies);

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

async function makeEmployee(pn: string, hiredAt: string | null): Promise<string> {
  return withTenant(pool, TENANT, (c) =>
    c.query(
      `insert into employees (tenant_id, personnel_number, display_name, hired_at)
       values ($1, $2, $3, $4) returning id`,
      [TENANT, pn, `Urlaub ${pn}`, hiredAt],
    ),
  ).then((r) => r.rows[0].id as string);
}

describe('E-01/E-02: Anspruch aus Profil (Verteilung) und Stammdaten (Eintritt)', () => {
  it('5-Tage-Woche ganzjaehrig -> 20 Tage; genommene Urlaubstage werden abgezogen', async () => {
    // Eintritt 01.01.2026: kein Vorjahresanspruch, also kein Uebertrag -
    // der Basistest prueft Anspruch/Abzug isoliert.
    const emp = await makeEmployee('VAC-1001', '2026-01-01');
    await asTenant(() =>
      vacation.setProfile({ employeeId: emp, validFrom: '2026-01-01', workdaysPerWeek: 5 }),
    );
    // 5 Urlaubstage Mo 06.07. - Fr 10.07.2026 (genehmigt).
    const req = await asTenant(() =>
      absence.createRequest({ employeeId: emp, type: 'vacation', from: '2026-07-06', to: '2026-07-10' }),
    );
    await asTenant(() => absence.decide({ id: req.id, action: 'approve' }));

    const s = await asTenant(() => vacation.summary(emp, 2026));
    expect(s.entitlementDays).toBe(20);
    expect(s.takenDays).toBe(5);
    expect(s.carryoverDays).toBe(0);
    expect(s.remainingDays).toBe(15);
  });

  it('Eintritt 15.07. -> Zwoelftelung aus den Stammdaten (8,33 Tage)', async () => {
    const emp = await makeEmployee('VAC-1002', '2026-07-15');
    await asTenant(() =>
      vacation.setProfile({ employeeId: emp, validFrom: '2026-07-15', workdaysPerWeek: 5 }),
    );
    const s = await asTenant(() => vacation.summary(emp, 2026));
    expect(s.entitlementDays).toBe(8.33);
  });

  it('E-07-Kopplung: genehmigte Elternzeit ueber volle Kalendermonate kuerzt den Anspruch', async () => {
    const emp = await makeEmployee('VAC-1003', '2020-01-01');
    await asTenant(() =>
      vacation.setProfile({ employeeId: emp, validFrom: '2020-01-01', workdaysPerWeek: 5 }),
    );
    // Elternzeit 01.03. - 30.06.2026 = 4 volle Kalendermonate.
    const req = await asTenant(() =>
      absence.createRequest({ employeeId: emp, type: 'parental_leave', from: '2026-03-01', to: '2026-06-30' }),
    );
    await asTenant(() => absence.decide({ id: req.id, action: 'approve' }));
    const s = await asTenant(() => vacation.summary(emp, 2026));
    expect(s.reductionTwelfths).toBe(4);
    expect(s.entitlementDays).toBe(13.33); // 20 - 20 x 4/12
  });
});

describe('E-03: Uebertrag mit konfigurierbarem Stichtag', () => {
  it('Rest aus dem Vorjahr erscheint als Uebertrag mit Stichtag 31.03. (Default)', async () => {
    const emp = await makeEmployee('VAC-2001', '2020-01-01');
    await asTenant(() =>
      vacation.setProfile({ employeeId: emp, validFrom: '2020-01-01', workdaysPerWeek: 5 }),
    );
    // 2025: Mo 07.07. - Do 31.07. = 19 Arbeitstage genommen -> 1 Tag Rest.
    const req = await asTenant(() =>
      absence.createRequest({ employeeId: emp, type: 'vacation', from: '2025-07-07', to: '2025-07-31' }),
    );
    await asTenant(() => absence.decide({ id: req.id, action: 'approve' }));

    const s = await asTenant(() => vacation.summary(emp, 2026));
    expect(s.carryoverDays).toBe(1); // 2025: Mo 07.07.-Do 31.07. = 19 Arbeitstage -> 1 Rest
    expect(s.carryoverExpiresOn).toBe('2026-03-31');
  });

  it('der Stichtag ist je Mandant konfigurierbar', async () => {
    await asTenant(() => vacation.setSettings({ carryoverDeadline: '06-30' }));
    const emp = await makeEmployee('VAC-2002', '2020-01-01');
    await asTenant(() =>
      vacation.setProfile({ employeeId: emp, validFrom: '2020-01-01', workdaysPerWeek: 5 }),
    );
    const s = await asTenant(() => vacation.summary(emp, 2026));
    expect(s.carryoverExpiresOn).toBe('2026-06-30');
    await asTenant(() => vacation.setSettings({ carryoverDeadline: '03-31' }));
  });
});
