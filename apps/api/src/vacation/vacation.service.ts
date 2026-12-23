import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  type Bundesland,
  type DistributionPeriod,
  computeVacationEntitlement,
  countWorkingDays,
  isHolidayAtLocation,
} from '@zeitvault/domain';
import type { SetVacationProfile, VacationSettingsInput } from '@zeitvault/types';
import { AbsencePolicyService } from '../absence/absence-policy.service';
import { AuditClient } from '../audit/audit.client';
import { TenantContextService } from '../common/tenant-context.service';
import {
  type AbsenceRequestRow,
  type EmployeeVacationProfileRow,
  type VacationNoticeRow,
  absenceRequests,
  employeeVacationProfiles,
  employees,
  notifications,
  vacationNotices,
  vacationSettings,
} from '../db/schema';
import { DB, type Database } from '../db/tokens';
import { WorkLocationService } from '../work-location/work-location.service';

/** Urlaubskonto eines Mitarbeitenden fuer ein Jahr (Tage hundertstel-genau). */
export interface VacationSummary {
  employeeId: string;
  year: number;
  /** Anspruch des Jahres (Engine: Verteilung, Zwoelftelung, E-07-Kuerzung). */
  entitlementDays: number;
  /** E-07: Kuerzungs-Zwoelftel aus genehmigten kuerzenden Abwesenheiten. */
  reductionTwelfths: number;
  /** Genommene (genehmigte) Urlaubstage des Jahres. */
  takenDays: number;
  /** Uebertrag aus dem Vorjahr (Rest, nie negativ). */
  carryoverDays: number;
  /** E-03: Stichtag, bis zu dem der Uebertrag genommen werden kann. */
  carryoverExpiresOn: string;
  /**
   * E-04: true, wenn der Uebertrag zum Stichtag verfallen ist - Verfall gibt
   * es NUR mit revisionssicherem Hinweis-Nachweis fuer das Vorjahr
   * (Mitwirkungsobliegenheit); ohne Nachweis bleibt der Uebertrag bestehen.
   */
  carryoverExpired: boolean;
  /** Anspruch + wirksamer Uebertrag - genommen. */
  remainingDays: number;
  /** Urlaubs-Arbeitstage je Woche laut Profil zum Stichtag (I-01: Tagessatz). */
  workdaysPerWeek: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function addIso(iso: string, delta: number): string {
  return new Date(new Date(`${iso}T00:00:00Z`).getTime() + delta * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Zu Verteilungs-Abschnitten der Engine gemappte Profilzeilen. */
function toDistributions(rows: readonly EmployeeVacationProfileRow[]): DistributionPeriod[] {
  return rows.map((r) => ({ from: r.validFrom, to: r.validTo, workdaysPerWeek: r.workdaysPerWeek }));
}

/** Volle KALENDERmonate des Jahres, die von den Intervallen abgedeckt sind. */
function fullyCoveredMonths(
  year: number,
  intervals: ReadonlyArray<{ from: string; to: string }>,
): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.from.localeCompare(b.from));
  const merged: Array<{ from: string; to: string }> = [];
  for (const iv of sorted) {
    const last = merged.at(-1);
    if (last && iv.from <= addIso(last.to, 1)) {
      if (iv.to > last.to) last.to = iv.to;
    } else {
      merged.push({ ...iv });
    }
  }
  let count = 0;
  for (let month = 1; month <= 12; month += 1) {
    const first = `${year}-${String(month).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const last = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    if (merged.some((iv) => iv.from <= first && iv.to >= last)) count += 1;
  }
  return count;
}

/**
 * Urlaubskonto (E-01/E-02/E-03): Anspruch aus der Domain-Engine
 * (Wochenverteilung mit Gueltigkeit, Zwoelftelung aus den Stammdaten,
 * E-07-Kuerzung aus genehmigten kuerzenden Abwesenheiten), genommene Tage
 * aus genehmigten Urlaubsantraegen (Arbeitstage Mo-Fr abzueglich
 * einsatzortscharfer Feiertage), Uebertrag aus dem Vorjahr mit
 * konfigurierbarem Stichtag. Verfall des Uebertrags erfolgt NUR mit
 * nachgewiesenem Hinweis (E-04; Mitwirkungsobliegenheit).
 */
@Injectable()
export class VacationService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
    private readonly workLocations: WorkLocationService,
    private readonly policies: AbsencePolicyService,
  ) {}

  private tx<T>(
    fn: (tx: Parameters<Parameters<Database['transaction']>[0]>[0], tenantId: string) => Promise<T>,
  ): Promise<T> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return fn(tx, ctx.tenantId);
    });
  }

  /** Legt einen Verteilungs-Abschnitt an; schliesst einen offenen Vorgaenger. */
  async setProfile(input: SetVacationProfile): Promise<EmployeeVacationProfileRow> {
    const ctx = this.tenantContext.require();
    const row = await this.tx(async (tx, tenantId) => {
      const emp = await tx
        .select({ id: employees.id })
        .from(employees)
        .where(and(eq(employees.tenantId, tenantId), eq(employees.id, input.employeeId)));
      if (!emp[0]) throw new NotFoundException('Mitarbeitender nicht gefunden.');
      // Offenen Vorgaenger (validTo IS NULL, validFrom < neuer Beginn) schliessen.
      await tx.execute(sql`
        update employee_vacation_profiles
           set valid_to = (${input.validFrom}::date - interval '1 day')::date
         where tenant_id = ${tenantId}
           and employee_id = ${input.employeeId}
           and valid_to is null
           and valid_from < ${input.validFrom}::date
      `);
      const inserted = await tx
        .insert(employeeVacationProfiles)
        .values({
          tenantId,
          employeeId: input.employeeId,
          validFrom: input.validFrom,
          validTo: input.validTo ?? null,
          workdaysPerWeek: input.workdaysPerWeek,
          baseWerktage: input.baseWerktage ?? 24,
        })
        .returning();
      return inserted[0];
    });
    if (!row) throw new Error('Urlaubsprofil konnte nicht gespeichert werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'vacation.profile_set',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: input.employeeId,
      payload: {
        validFrom: input.validFrom,
        validTo: input.validTo ?? '',
        workdaysPerWeek: input.workdaysPerWeek,
        baseWerktage: input.baseWerktage ?? 24,
      },
    });
    return row;
  }

  /** E-03: Uebertragsstichtag ('MM-DD') je Mandant setzen (auditiert). */
  async setSettings(input: VacationSettingsInput): Promise<void> {
    const ctx = this.tenantContext.require();
    await this.tx(async (tx, tenantId) => {
      await tx
        .insert(vacationSettings)
        .values({ tenantId, carryoverDeadline: input.carryoverDeadline, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: [vacationSettings.tenantId],
          set: { carryoverDeadline: input.carryoverDeadline, updatedAt: new Date() },
        });
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'vacation.settings_set',
      actorId: ctx.userId,
      subjectType: 'vacation_settings',
      subjectId: ctx.tenantId,
      payload: { carryoverDeadline: input.carryoverDeadline },
    });
  }

  async carryoverDeadline(): Promise<string> {
    const rows = await this.tx(async (tx, tenantId) =>
      tx.select().from(vacationSettings).where(eq(vacationSettings.tenantId, tenantId)),
    );
    return rows[0]?.carryoverDeadline ?? '03-31';
  }

  /**
   * Urlaubskonto fuer ein Jahr (inkl. Vorjahres-Uebertrag). `asOf` ist der
   * Bewertungsstichtag (Default: heute) - nach dem Uebertragsstichtag
   * verfaellt der Uebertrag NUR, wenn fuer das Vorjahr ein Hinweis-Nachweis
   * existiert, der bis zum Stichtag zugestellt wurde (E-04).
   */
  async summary(
    employeeId: string,
    year: number,
    asOf: string = new Date().toISOString().slice(0, 10),
  ): Promise<VacationSummary> {
    const [current, previous, deadline] = [
      await this.yearFigures(employeeId, year),
      await this.yearFigures(employeeId, year - 1),
      await this.carryoverDeadline(),
    ];
    const profileRows = await this.profileRows(employeeId);
    const atAsOf = [...profileRows]
      .filter((r) => r.validFrom <= asOf)
      .sort((a, b) => a.validFrom.localeCompare(b.validFrom))
      .at(-1);
    const carryoverDays = Math.max(
      0,
      Math.round((previous.entitlementDays - previous.takenDays) * 100) / 100,
    );
    const carryoverExpiresOn = `${year}-${deadline}`;
    let carryoverExpired = false;
    if (carryoverDays > 0 && asOf > carryoverExpiresOn) {
      carryoverExpired = await this.noticeExists(employeeId, year - 1, carryoverExpiresOn);
    }
    const effectiveCarryover = carryoverExpired ? 0 : carryoverDays;
    const remainingDays =
      Math.round((current.entitlementDays + effectiveCarryover - current.takenDays) * 100) / 100;
    return {
      employeeId,
      year,
      entitlementDays: current.entitlementDays,
      reductionTwelfths: current.reductionTwelfths,
      takenDays: current.takenDays,
      carryoverDays,
      carryoverExpiresOn,
      carryoverExpired,
      remainingDays,
      workdaysPerWeek: atAsOf?.workdaysPerWeek ?? 0,
    };
  }

  /** Profilzeilen des Mitarbeitenden, nach Gueltigkeitsbeginn sortiert. */
  private async profileRows(employeeId: string): Promise<EmployeeVacationProfileRow[]> {
    return this.tx(async (tx, tenantId) =>
      tx
        .select()
        .from(employeeVacationProfiles)
        .where(
          and(
            eq(employeeVacationProfiles.tenantId, tenantId),
            eq(employeeVacationProfiles.employeeId, employeeId),
          ),
        )
        .orderBy(asc(employeeVacationProfiles.validFrom)),
    );
  }

  /** Gibt es einen bis `byIsoDate` zugestellten Hinweis fuer das Urlaubsjahr? */
  private async noticeExists(
    employeeId: string,
    year: number,
    byIsoDate: string,
  ): Promise<boolean> {
    const rows = await this.tx(async (tx, tenantId) =>
      tx
        .select({ id: vacationNotices.id, sentAt: vacationNotices.sentAt })
        .from(vacationNotices)
        .where(
          and(
            eq(vacationNotices.tenantId, tenantId),
            eq(vacationNotices.employeeId, employeeId),
            eq(vacationNotices.year, year),
          ),
        ),
    );
    return rows.some((r) => r.sentAt.toISOString().slice(0, 10) <= byIsoDate);
  }

  /**
   * E-04: versendet den Hinweis (Resturlaub + Verfallsdatum + Aufforderung)
   * an alle Mitarbeitenden mit Resturlaub im Jahr: Zustellung in die
   * Benachrichtigungs-Inbox, revisionssicherer Versandnachweis
   * (vacation_notices, append-only) und AuditEvent je Hinweis.
   */
  async sendNotices(year: number): Promise<VacationNoticeRow[]> {
    const ctx = this.tenantContext.require();
    const deadline = await this.carryoverDeadline();
    const emps = await this.tx(async (tx, tenantId) =>
      tx
        .select()
        .from(employees)
        .where(and(eq(employees.tenantId, tenantId), eq(employees.status, 'active'))),
    );
    const sent: VacationNoticeRow[] = [];
    for (const emp of emps) {
      let rest = 0;
      try {
        const figures = await this.yearFigures(emp.id, year);
        rest = Math.max(
          0,
          Math.round((figures.entitlementDays - figures.takenDays) * 100) / 100,
        );
      } catch {
        continue; // kein Urlaubsprofil -> kein berechenbarer Anspruch, kein Hinweis
      }
      if (rest <= 0) continue;
      const expiry = `${year + 1}-${deadline}`;
      const recipient = `${emp.displayName} (${emp.personnelNumber})`;
      const content =
        `Hinweis nach der Mitwirkungsobliegenheit: Sie haben fuer ${year} noch ` +
        `${rest} Tage Resturlaub. Bitte beantragen Sie den Urlaub rechtzeitig - ` +
        `nicht genommener Resturlaub verfaellt zum ${expiry}, wenn er trotz dieses ` +
        'Hinweises nicht genommen wird.';
      const row = await this.tx(async (tx, tenantId) => {
        const inserted = await tx
          .insert(vacationNotices)
          .values({ tenantId, employeeId: emp.id, year, recipient, content })
          .returning();
        // Zustellung in die Inbox des Mitarbeitenden (automatisierter Versand).
        await tx.insert(notifications).values({
          tenantId,
          audience: 'employee',
          employeeId: emp.id,
          code: 'VACATION_FORFEITURE_NOTICE',
          severity: 'warning',
          message: content,
        });
        return inserted[0];
      });
      if (!row) continue;
      await this.audit.append({
        tenantId: ctx.tenantId,
        action: 'vacation.notice_sent',
        actorId: ctx.userId,
        subjectType: 'vacation_notice',
        subjectId: row.id,
        payload: { employeeId: emp.id, year, recipient, restDays: rest, expiresOn: expiry },
      });
      sent.push(row);
    }
    return sent;
  }

  /** Anspruch + genommene Tage EINES Jahres (ohne Uebertrag). */
  private async yearFigures(
    employeeId: string,
    year: number,
  ): Promise<{ entitlementDays: number; reductionTwelfths: number; takenDays: number }> {
    const { emp, profiles, absences } = await this.tx(async (tx, tenantId) => {
      const empRows = await tx
        .select()
        .from(employees)
        .where(and(eq(employees.tenantId, tenantId), eq(employees.id, employeeId)));
      if (!empRows[0]) throw new NotFoundException('Mitarbeitender nicht gefunden.');
      const profileRows = await tx
        .select()
        .from(employeeVacationProfiles)
        .where(
          and(
            eq(employeeVacationProfiles.tenantId, tenantId),
            eq(employeeVacationProfiles.employeeId, employeeId),
          ),
        )
        .orderBy(asc(employeeVacationProfiles.validFrom));
      const absenceRows = await tx
        .select()
        .from(absenceRequests)
        .where(
          and(
            eq(absenceRequests.tenantId, tenantId),
            eq(absenceRequests.employeeId, employeeId),
            eq(absenceRequests.status, 'approved'),
          ),
        );
      return { emp: empRows[0], profiles: profileRows, absences: absenceRows };
    });
    if (profiles.length === 0) {
      throw new BadRequestException(
        'Kein Urlaubsprofil (Wochenverteilung) hinterlegt - Anspruch nicht berechenbar (E-01).',
      );
    }
    const bases = new Set(profiles.map((p) => p.baseWerktage));
    if (bases.size > 1) {
      throw new BadRequestException(
        'Unterschiedliche vertragliche Urlaubsbasen in den Profil-Abschnitten werden nicht unterstuetzt.',
      );
    }

    const policies = await this.policies.effectivePolicies();
    const yearStart = `${year}-01-01`;
    const yearEnd = `${year}-12-31`;
    const clip = (a: AbsenceRequestRow): { from: string; to: string } | null => {
      const from = a.fromDate > yearStart ? a.fromDate : yearStart;
      const to = a.toDate < yearEnd ? a.toDate : yearEnd;
      return from <= to ? { from, to } : null;
    };

    // E-07: volle Kalendermonate unter kuerzenden Abwesenheiten.
    const reducingIntervals = absences
      .filter((a) => policies.get(a.type as Parameters<typeof policies.get>[0])?.reducesVacation)
      .map(clip)
      .filter((iv): iv is { from: string; to: string } => iv !== null);
    const reductionTwelfths = fullyCoveredMonths(year, reducingIntervals);

    const entitlement = computeVacationEntitlement({
      year,
      hiredAt: emp.hiredAt,
      leftAt: emp.leftAt,
      distributions: toDistributions(profiles),
      baseWerktage: profiles[0]!.baseWerktage,
      reductionTwelfths,
    });

    // Genommene Urlaubstage: Arbeitstage Mo-Fr abzueglich einsatzortscharfer
    // Feiertage (C-08). Hinweis: ein wochentag-genaues Verteilungsmodell
    // existiert noch nicht (findings).
    const resolved = await this.workLocations.resolve(employeeId, yearStart);
    const holidayLocation = {
      stateCode: (resolved.countryCode === 'DE' ? resolved.stateCode : null) as Bundesland | null,
      municipalHolidayKeys: resolved.municipalHolidayKeys,
    };
    // Tagesmengen-Logik: genommene Urlaubs-ARBEITSTAGE abzueglich der Tage,
    // die von genehmigter Krankheit MIT AU-Nachweis ueberdeckt sind
    // (E-05, Paragraf 9 BUrlG: Nachgewaehrung).
    const vacationDays = new Set<string>();
    for (const a of absences) {
      if (a.type !== 'vacation') continue;
      const iv = clip(a);
      if (!iv) continue;
      for (let d = iv.from; d <= iv.to; d = addIso(d, 1)) {
        if (countWorkingDays(d, d, (iso) => isHolidayAtLocation(iso, holidayLocation)) === 1) {
          vacationDays.add(d);
        }
      }
    }
    for (const a of absences) {
      if (a.type !== 'sick' || !a.certificate) continue;
      const iv = clip(a);
      if (!iv) continue;
      for (let d = iv.from; d <= iv.to; d = addIso(d, 1)) {
        vacationDays.delete(d);
      }
    }
    const takenDays = vacationDays.size;
    return { entitlementDays: entitlement.days, reductionTwelfths, takenDays };
  }
}
