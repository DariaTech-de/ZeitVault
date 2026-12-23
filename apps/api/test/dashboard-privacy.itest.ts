import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { AnalyticsSettingsService } from '../src/admin/analytics-settings.service';
import { DashboardService } from '../src/admin/dashboard.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations, withTenant } from './db';

// H-01 (Paragraf 87 Abs. 1 Nr. 6 BetrVG): konfigurierbares Auswertungsverbot.
// Ist die individuelle Leistungsauswertung deaktiviert, liefern Auswertungen
// nur aggregierte/anonymisierte Daten (k-Anonymitaet, k >= 5).
const stamp = Date.now();
const TENANT = `itest-anon-${stamp}`;

let pool: Pool;
let dashboard: DashboardService;
let settings: AnalyticsSettingsService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const rules = new RuleResolutionService(db, tenantContext);
  settings = new AnalyticsSettingsService(db, tenantContext, auditStub);
  dashboard = new DashboardService(db, tenantContext, workLocations, rules, settings);

  await asTenant(() =>
    workLocations.create({
      name: 'Werk Muenchen',
      countryCode: 'DE',
      stateCode: 'BY',
      timeZone: 'Europe/Berlin',
      isDefault: true,
    }),
  );
  // Drei Mitarbeitende (< k = 5) mit Stempeln von heute.
  for (let i = 1; i <= 3; i += 1) {
    const emp = await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into employees (tenant_id, personnel_number, display_name)
         values ($1, $2, $3) returning id`,
        [TENANT, `AN-${i}`, `Anonym Probe ${i}`],
      ),
    ).then((r) => r.rows[0].id as string);
    await withTenant(pool, TENANT, (c) =>
      c.query(
        `insert into stamp_events (tenant_id, employee_id, kind, occurred_at, source)
         values ($1, $2, 'clock_in', now() - interval '2 hours', 'web')`,
        [TENANT, emp],
      ),
    );
  }
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('H-01: Auswertungsverbot mit k-Anonymitaet', () => {
  it('Default: individuelle Auswertung aktiv - Dashboard zeigt Namen', async () => {
    const data = await asTenant(() => dashboard.getDashboard());
    expect(data.individualEvaluation).toBe(true);
    expect(data.recentStamps.length).toBeGreaterThan(0);
    expect(data.recentStamps[0]!.employeeName).toContain('Anonym Probe');
  });

  it('deaktiviert: keine personenbezogenen Listen, Kleingruppen-KPIs unterdrueckt (k >= 5)', async () => {
    await asTenant(() => settings.set({ individualEvaluation: false }));
    const data = await asTenant(() => dashboard.getDashboard());
    expect(data.individualEvaluation).toBe(false);
    // Personenbezogene Listen sind leer (anonymisiert geht hier nicht ohne
    // Re-Identifikation ueber Zeitpunkte).
    expect(data.recentStamps).toHaveLength(0);
    expect(data.recentBookings).toHaveLength(0);
    // Aggregierte KPIs unter k = 5 werden unterdrueckt (null, nicht 0).
    expect(data.kpis.employees).toBe(3);
    expect(data.kpis.presentNow).toBeNull();
    expect(data.kpis.weekMinutes).toBeNull();
    expect(data.activity.every((a) => a.minutes === null)).toBe(true);
  });

  it('die Einstellung ist persistiert und auditiert abrufbar', async () => {
    expect(await asTenant(() => settings.get())).toMatchObject({ individualEvaluation: false });
    await asTenant(() => settings.set({ individualEvaluation: true }));
    expect(await asTenant(() => settings.get())).toMatchObject({ individualEvaluation: true });
  });
});
