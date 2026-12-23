import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditClient } from '../src/audit/audit.client';
import { TenantContextService } from '../src/common/tenant-context.service';
import * as schema from '../src/db/schema';
import type { Database } from '../src/db/tokens';
import { ReprocessingService } from '../src/rules/reprocessing.service';
import { RuleResolutionService } from '../src/rules/rule-resolution.service';
import { RulesService } from '../src/rules/rules.service';
import { WorkLocationService } from '../src/work-location/work-location.service';
import { makePool, runMigrations } from './db';

// G-06: Verfahrensdokumentation als SYSTEMSEITIG GENERIERTES Artefakt -
// aktive Regelsaetze pro Stichtag, deterministisch mit Pruefsumme
// (gleicher Bestand + gleicher Stichtag = gleiche Pruefsumme).
const stamp = Date.now();
const TENANT = `itest-stmt-${stamp}`;

let pool: Pool;
let rules: RulesService;
let tenantContext: TenantContextService;

const auditStub = { append: async () => undefined } as unknown as AuditClient;

beforeAll(async () => {
  pool = makePool();
  await runMigrations(pool);
  const db = drizzle(pool, { schema }) as unknown as Database;
  tenantContext = new TenantContextService();
  const workLocations = new WorkLocationService(db, tenantContext, auditStub);
  const resolution = new RuleResolutionService(db, tenantContext);
  const reprocessing = new ReprocessingService(db, tenantContext, auditStub, resolution, workLocations);
  rules = new RulesService(db, tenantContext, auditStub, reprocessing);

  const tv = await asTenant(() =>
    rules.createAgreement({
      kind: 'collective_agreement',
      name: 'MTV Metall Beispiel',
      validFrom: '2026-01-01',
    }),
  );
  await asTenant(() =>
    rules.createRuleSet({
      name: 'MTV 35-h-Woche',
      layer: 'collective_agreement',
      collectiveAgreementId: tv.id,
      validFrom: '2026-01-01',
      validTo: '2026-12-31',
      params: { contractualWeeklyMinutes: 35 * 60 },
    }),
  );
  await asTenant(() =>
    rules.createRuleSet({
      name: 'MTV Altregel 2025',
      layer: 'collective_agreement',
      collectiveAgreementId: tv.id,
      validFrom: '2025-01-01',
      validTo: '2025-12-31',
      params: { contractualWeeklyMinutes: 36 * 60 },
    }),
  );
});

afterAll(async () => {
  await pool.end();
});

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: TENANT, userId: 'itest', roles: ['admin'] }, fn);
}

describe('G-06: generierter Regelstand pro Stichtag', () => {
  it('enthaelt nur am Stichtag gueltige Saetze mit Ebene, Referenz, Gueltigkeit und Parametern', async () => {
    const doc = await asTenant(() => rules.statement('2026-06-01'));
    expect(doc.asOf).toBe('2026-06-01');
    expect(doc.markdown).toContain('MTV 35-h-Woche');
    expect(doc.markdown).toContain('MTV Metall Beispiel');
    expect(doc.markdown).toContain('contractualWeeklyMinutes');
    expect(doc.markdown).toContain('2100');
    expect(doc.markdown).not.toContain('MTV Altregel 2025');
    // Gesetzes-Baseline ist Teil der Verfahrensdoku.
    expect(doc.markdown).toContain('ArbZG');
  });

  it('ist deterministisch: gleicher Bestand + Stichtag = gleiche Pruefsumme', async () => {
    const a = await asTenant(() => rules.statement('2026-06-01'));
    const b = await asTenant(() => rules.statement('2026-06-01'));
    expect(a.checksum).toBe(b.checksum);
    const other = await asTenant(() => rules.statement('2025-06-01'));
    expect(other.checksum).not.toBe(a.checksum);
    expect(other.markdown).toContain('MTV Altregel 2025');
  });
});
