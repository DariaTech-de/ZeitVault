import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { ROLES_KEY } from './roles.decorator';
import { AbsenceController } from '../absence/absence.controller';
import { AccountsController } from '../accounts/accounts.controller';
import { AdminController } from '../admin/admin.controller';
import { CorrectionController } from '../correction/correction.controller';
import { EauController } from '../eau/eau.controller';
import { ExportController } from '../export/export.controller';
import { GeofenceController } from '../geofence/geofence.controller';
import { HealthController } from '../health/health.controller';
import { LicensingController } from '../licensing/licensing.controller';
import { MeController } from '../me/me.controller';
import { NotificationsController } from '../notifications/notifications.controller';
import { PeriodController } from '../period/period.controller';
import { PlatformController } from '../platform/platform.controller';
import { ProjectController } from '../project/project.controller';
import { ReportingController } from '../reporting/reporting.controller';
import { RetentionController } from '../retention/retention.controller';
import { RulesController } from '../rules/rules.controller';
import { ScimController } from '../scim/scim.controller';
import { ScimTokenController } from '../scim/scim-token.controller';
import { StampingController } from '../stamping/stamping.controller';
import { KioskController } from '../terminal/kiosk.controller';
import { TerminalController } from '../terminal/terminal.controller';
import { VacationController } from '../vacation/vacation.controller';
import { WorkLocationController } from '../work-location/work-location.controller';
import { WorkTimeController } from '../work-time/work-time.controller';

const CONTROLLERS = [
  AbsenceController, AccountsController, AdminController, CorrectionController,
  EauController, ExportController, GeofenceController, HealthController,
  LicensingController, MeController, NotificationsController, PeriodController,
  PlatformController, ProjectController, ReportingController, RetentionController,
  RulesController, ScimController, ScimTokenController, StampingController, KioskController, TerminalController,
  VacationController, WorkLocationController, WorkTimeController,
];

function buildMatrix(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const ctrl of CONTROLLERS) {
    const base = String(Reflect.getMetadata('path', ctrl) ?? '');
    const proto = ctrl.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const handler = proto[name];
      if (typeof handler !== 'function') continue;
      const path = Reflect.getMetadata('path', handler);
      const method = Reflect.getMetadata('method', handler) as number | undefined;
      if (path === undefined || method === undefined) continue;
      const roles = ((Reflect.getMetadata(ROLES_KEY, handler) ??
        Reflect.getMetadata(ROLES_KEY, ctrl) ??
        []) as string[]);
      const url = `/${base}/${String(path)}`.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
      out[`${RequestMethod[method]} ${url}`] = roles.length ? [...roles].sort().join(',') : '*';
    }
  }
  return out;
}

/**
 * H-02: Die Berechtigungsmatrix ist GETESTET, nicht nur dokumentiert.
 * '*' = alle authentifizierten Rollen (Selbstbedienung); sonst die
 * zugelassenen Rollen (alphabetisch). JEDE Routenaenderung muss diese
 * Matrix bewusst anpassen. Datenminimierung: Fuehrungskraefte sehen keine
 * Lohndaten (Lohnexport, Zuschlagsbetraege nur Administration); die
 * auditor-Rolle (G-05) ist read-only - einzige POST-Ausnahme ist der
 * GoBD-Pruefexport (liest Daten, erzeugt nur ein Exportprotokoll).
 */
const EXPECTED: Record<string, string> = {
  'GET /absences/types': '*',
  'POST /absences/types': 'admin',
  'POST /absences/delegations': 'admin,manager',
  'GET /absences/delegations': 'admin,manager',
  'POST /absences/delegations/:id/revoke': 'admin,manager',
  'POST /absences/escalations/run': 'admin,manager',
  'POST /absences': '*',
  'POST /absences/:id/approve': 'admin,employee,manager',
  'POST /absences/:id/reject': 'admin,employee,manager',
  'POST /absences/:id/cancel': '*',
  'GET /absences': '*',
  'POST /accounts/transactions': 'admin,manager',
  'POST /accounts/flextime/cap': 'admin',
  // D-02 (ADR-0023): Jahresarbeitszeitkonto.
  'POST /accounts/annual/accrual': 'admin',
  'POST /accounts/annual/cap': 'admin',
  'GET /accounts/annual-status': '*',
  'GET /accounts/balances': '*',
  'GET /accounts/statement': '*',
  'GET /admin/overview': 'admin',
  'GET /admin/analytics-settings': 'admin',
  'PUT /admin/analytics-settings': 'admin',
  'GET /admin/org-units': 'admin,manager',
  'POST /admin/org-units': 'admin',
  'PUT /admin/employees/:id/org-unit': 'admin',
  'GET /admin/dashboard': 'admin,manager',
  'GET /admin/employees': 'admin',
  'POST /admin/employees': 'admin',
  'PUT /admin/employees/:id': 'admin',
  'PUT /admin/employees/:id/photo': 'admin',
  'GET /admin/employees/:id/photo': 'admin,manager',
  'DELETE /admin/employees/:id/photo': 'admin',
  'POST /corrections': '*',
  'POST /corrections/:id/approve': 'admin,manager',
  'POST /corrections/:id/reject': 'admin,manager',
  'GET /corrections': '*',
  'POST /eau/requests': 'admin,manager',
  'GET /eau/requests': 'admin,manager',
  'POST /exports/gobd': 'admin,auditor,manager',
  'POST /exports/payroll': 'admin',
  'GET /exports/payroll-targets': 'admin',
  'POST /exports/kug-evidence': 'admin',
  'POST /exports/accruals': 'admin',
  'GET /exports/payroll-mapping': 'admin,manager',
  'PUT /exports/payroll-mapping': 'admin',
  'DELETE /exports/payroll-mapping/:category': 'admin',
  'GET /exports': 'admin,auditor,manager',
  'GET /exports/:id': 'admin,auditor,manager',
  'GET /geofence/settings': 'admin,manager',
  'PUT /geofence/settings': 'admin',
  'GET /geofence/sites': 'admin,manager',
  'POST /geofence/sites': 'admin',
  'DELETE /geofence/sites/:id': 'admin',
  'GET /geofence/review': 'admin,manager',
  'POST /geofence/flags': 'admin,manager',
  'GET /health': '*',
  'GET /license': 'admin,manager',
  'POST /license': 'admin',
  'GET /me': '*',
  'GET /notifications': 'admin,manager',
  'POST /notifications/:id/read': 'admin,manager',
  'GET /periods': 'admin,manager',
  'POST /periods/:period/approve-employee': '*',
  'POST /periods/:period/approve-manager': 'admin,manager',
  'POST /periods/:period/freeze': 'admin',
  'GET /info': '*',
  'POST /projects': 'admin,manager',
  'GET /projects': '*',
  'POST /projects/:id/bookings': '*',
  'GET /projects/:id/summary': '*',
  'GET /reports/timesheet': '*',
  'GET /reports/violations': 'admin,auditor,manager',
  'GET /reports/violations-summary': 'admin,works_council',
  // J-03 SCIM: eigener mandantengebundener Bearer-Token-Guard (kein
  // Nutzer-Rollenmodell) - '*' heisst hier: Zugriff NUR mit SCIM-Token.
  'GET /scim/v2/ServiceProviderConfig': '*',
  'GET /scim/v2/Users': '*',
  'GET /scim/v2/Users/:id': '*',
  'POST /scim/v2/Users': '*',
  'PATCH /scim/v2/Users/:id': '*',
  'DELETE /scim/v2/Users/:id': '*',
  'POST /admin/scim-tokens': 'admin',
  'GET /admin/scim-tokens': 'admin',
  'POST /admin/scim-tokens/:id/revoke': 'admin',
  'GET /reports/sunday-rest': 'admin,auditor,manager',
  'GET /reports/averaging': 'admin,auditor,manager',
  'GET /reports/balances': 'admin,manager',
  'GET /reports/recording-gaps': 'admin,auditor,manager',
  'GET /reports/surcharges': 'admin',
  'GET /retention/employees/:id/gdpr-export': 'admin',
  'POST /retention/employees/:id/block': 'admin',
  'POST /retention/employees/:id/anonymize': 'admin',
  'GET /retention/due': 'admin',
  'POST /rules/agreements': 'admin',
  'GET /rules/agreements': 'admin,manager',
  'DELETE /rules/agreements/:id': 'admin',
  'POST /rules/rule-sets': 'admin',
  'GET /rules/rule-sets': 'admin,manager',
  'DELETE /rules/rule-sets/:id': 'admin',
  'POST /rules/groups': 'admin',
  'GET /rules/groups': 'admin,manager',
  'POST /rules/groups/assignments': 'admin',
  'GET /rules/reprocessing-runs': 'admin,manager',
  'GET /rules/statement': 'admin,auditor',
  'GET /rules/effective': 'admin,manager',
  'POST /stamp/clock-in': '*',
  'POST /stamp/break-start': '*',
  'POST /stamp/break-end': '*',
  'POST /stamp/clock-out': '*',
  'POST /stamp/corrections': '*',
  'GET /stamp/today': '*',
  'GET /stamp/events': '*',
  'POST /stamp/sync': '*',
  'POST /kiosk/identify': '*',
  'POST /kiosk/stamp': '*',
  'GET /kiosk/employee/:id/photo': '*',
  'POST /terminal/devices': 'admin',
  'GET /terminal/devices': 'admin,manager',
  'DELETE /terminal/devices/:id': 'admin',
  'POST /terminal/nfc': 'admin',
  'GET /terminal/nfc': 'admin,manager',
  'GET /vacation/summary': '*',
  'PUT /vacation/profile': 'admin',
  'GET /vacation/settings': 'admin,manager',
  'PUT /vacation/settings': 'admin',
  'POST /vacation/notices': 'admin',
  'GET /vacation/:employeeId/:year': '*',
  'POST /work-locations': 'admin',
  'GET /work-locations': 'admin,manager',
  'DELETE /work-locations/:id': 'admin',
  'POST /work-locations/assignments': 'admin',
  'GET /work-locations/assignments': 'admin,manager',
  'POST /work-time/models': 'admin',
  'GET /work-time/models': '*',
  'GET /work-time/holidays': '*',
  'POST /work-time/surcharges': '*',
};

describe('H-02: Berechtigungsmatrix je Endpunkt', () => {
  const actual = buildMatrix();

  it('entspricht exakt der dokumentierten Matrix (keine Route fehlt oder kam ungeprueft dazu)', () => {
    expect(actual).toEqual(EXPECTED);
  });

  it('Datenminimierung: Fuehrungskraefte sehen keine Lohndaten', () => {
    expect(actual['POST /exports/payroll']).toBe('admin');
    expect(actual['GET /reports/surcharges']).toBe('admin');
  });

  it('auditor ist read-only (einzige POST-Ausnahme: GoBD-Pruefexport)', () => {
    for (const [route, roles] of Object.entries(actual)) {
      if (!roles.includes('auditor')) continue;
      const writing = /^(POST|PUT|DELETE|PATCH) /.test(route);
      if (writing) {
        expect(route).toBe('POST /exports/gobd');
      }
    }
  });

  // H-03: Die Betriebsrats-Rolle sieht ausschliesslich den AGGREGIERTEN
  // Verstossbericht - keine Stundenzettel, Konten oder Einzelreports.
  it('works_council hat genau eine Route: den aggregierten Verstossbericht', () => {
    const wcRoutes = Object.entries(buildMatrix())
      .filter(([, roles]) => roles.split(',').includes('works_council'))
      .map(([route]) => route);
    expect(wcRoutes).toEqual(['GET /reports/violations-summary']);
  });
});
