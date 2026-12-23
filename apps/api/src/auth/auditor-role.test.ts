import { describe, expect, it } from 'vitest';
import { ROLES_KEY } from './roles.decorator';
import { AccountsController } from '../accounts/accounts.controller';
import { ExportController } from '../export/export.controller';
import { PeriodController } from '../period/period.controller';
import { ReportingController } from '../reporting/reporting.controller';

// G-05: Read-only-Prueferzugang (Zoll/FKS, DRV-Betriebspruefung Paragraf 28p
// SGB IV) ueber die eigene Rolle `auditor`: Pruefexporte und Reports JA,
// schreibende Aktionen NEIN.
function rolesOf(target: object, method: string): string[] {
  return (Reflect.getMetadata(ROLES_KEY, (target as Record<string, never>)[method]) ??
    []) as string[];
}

describe('G-05: auditor-Rolle', () => {
  it('darf Pruefexporte erzeugen und lesen (frei waehlbarer Zeitraum)', () => {
    expect(rolesOf(ExportController.prototype, 'gobd')).toContain('auditor');
    expect(rolesOf(ExportController.prototype, 'list')).toContain('auditor');
    expect(rolesOf(ExportController.prototype, 'get')).toContain('auditor');
  });

  it('darf Compliance-Reports lesen', () => {
    expect(rolesOf(ReportingController.prototype, 'violations')).toContain('auditor');
    expect(rolesOf(ReportingController.prototype, 'recordingGaps')).toContain('auditor');
    expect(rolesOf(ReportingController.prototype, 'sundayRest')).toContain('auditor');
  });

  it('hat KEINE schreibenden Rechte (Lohnexport, Buchungen, Freeze, Mapping)', () => {
    expect(rolesOf(ExportController.prototype, 'payroll')).not.toContain('auditor');
    expect(rolesOf(ExportController.prototype, 'setMapping')).not.toContain('auditor');
    expect(rolesOf(AccountsController.prototype, 'post')).not.toContain('auditor');
    expect(rolesOf(AccountsController.prototype, 'capFlextime')).not.toContain('auditor');
    expect(rolesOf(PeriodController.prototype, 'freeze')).not.toContain('auditor');
  });
});
