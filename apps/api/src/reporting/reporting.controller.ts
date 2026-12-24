import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TenantGuard } from '../common/tenant.guard';
import {
  type ViolationsSummary,
  type AveragingEntry,
  type RecordingGapEntry,
  type BalanceListEntry,
  ReportingService,
  type SundayRestEntry,
  type Timesheet,
  type ViolationEntry,
} from './reporting.service';
import { type SurchargeReportEntry, SurchargeReportService } from './surcharge-report.service';

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Erwartet YYYY-MM-DD');
const uuidSchema = z.string().uuid();

@ApiTags('Auswertungen')
@ApiBearerAuth()
@UseGuards(TenantGuard, RolesGuard)
@Controller('reports')
export class ReportingController {
  constructor(
    private readonly reporting: ReportingService,
    private readonly surcharges: SurchargeReportService,
  ) {}

  /** Stundenzettel je Mitarbeitenden und Zeitraum. */
  @Get('timesheet')
  async timesheet(
    @Query('employeeId') employeeId: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ): Promise<Timesheet> {
    return this.reporting.timesheet(
      uuidSchema.parse(employeeId),
      isoDateSchema.parse(from),
      isoDateSchema.parse(to),
    );
  }

  /** Verstoßreport ueber alle Mitarbeitenden (nur Vorgesetzte/Administration). */
  @Get('violations')
  @Roles('manager', 'admin', 'auditor')
  async violations(
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('orgUnitId') orgUnitId?: string,
    @Query('code') code?: string,
  ): Promise<ViolationEntry[]> {
    // I-02: optionale Filter nach Organisationseinheit und Verstossart.
    const filter = {
      orgUnitId: orgUnitId ? z.string().uuid().parse(orgUnitId) : undefined,
      code: code ? z.string().regex(/^[A-Z_]+$/).parse(code) : undefined,
    };
    return this.reporting.violations(isoDateSchema.parse(from), isoDateSchema.parse(to), filter);
  }

  /**
   * H-03: aggregierter Verstossbericht fuer den Betriebsrat - Zahlen je
   * Orgeinheit/Verstossart mit k-Anonymitaet, OHNE Einzelleistungsdaten.
   * Die Rolle works_council hat ausschliesslich diese Route (Matrix-Test).
   */
  @Get('violations-summary')
  @Roles('admin', 'works_council')
  async violationsSummary(
    @Query('from') from: string,
    @Query('to') to: string,
  ): Promise<ViolationsSummary> {
    return this.reporting.violationsSummary(isoDateSchema.parse(from), isoDateSchema.parse(to));
  }

  /** Saldenliste aller Mitarbeitenden (nur Vorgesetzte/Administration). */
  /** Sonn-/Feiertagsruhe B-06 (Ersatzruhetag-Fristen, freie Sonntage). */
  @Get('sunday-rest')
  @Roles('manager', 'admin', 'auditor')
  async sundayRest(@Query('year') year: string): Promise<SundayRestEntry[]> {
    return this.reporting.sundayRestReport(z.coerce.number().int().min(2000).max(2100).parse(year));
  }

  /** Durchschnittspruefung B-01/B-04 zum Stichtag (rueckblickendes Fenster). */
  @Get('averaging')
  @Roles('manager', 'admin', 'auditor')
  async averaging(@Query('to') to: string): Promise<AveragingEntry[]> {
    return this.reporting.workingTimeAverages(isoDateSchema.parse(to));
  }

  @Get('balances')
  @Roles('manager', 'admin')
  async balances(): Promise<BalanceListEntry[]> {
    return this.reporting.balanceList();
  }

  /** G-04: Erfassungsluecken > 7 Tage (Paragraf 17 MiLoG / Paragraf 16 ArbZG). */
  @Get('recording-gaps')
  @Roles('manager', 'admin', 'auditor')
  async recordingGaps(
    @Query('from') from: string,
    @Query('to') to: string,
  ): Promise<RecordingGapEntry[]> {
    return this.reporting.recordingGaps(isoDateSchema.parse(from), isoDateSchema.parse(to));
  }

  /** Paragraf-3b-Zuschlaege (C-01..C-08, K-04) je Mitarbeitenden und Zeitraum. */
  @Get('surcharges')
  // H-02: enthaelt Grundlohn/Betraege (Lohndaten) - nur Administration.
  @Roles('admin')
  async surchargeReport(
    @Query('from') from: string,
    @Query('to') to: string,
  ): Promise<SurchargeReportEntry[]> {
    return this.surcharges.report(isoDateSchema.parse(from), isoDateSchema.parse(to));
  }
}
