import { Body, Controller, Delete, Get, NotFoundException, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { listPayrollAdapters } from '@zeitvault/domain';
import { payrollCategorySchema, setPayrollMappingSchema } from '@zeitvault/types';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TenantGuard } from '../common/tenant.guard';
import type { ExportJobRow, PayrollMappingRow } from '../db/schema';
import { ExportResult, ExportService } from './export.service';
import { PayrollMappingService } from './payroll-mapping.service';

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Erwartet YYYY-MM-DD');
const formatSchema = z.enum(['csv', 'json']).default('csv');

@ApiTags('Export')
@ApiBearerAuth()
@UseGuards(TenantGuard, RolesGuard)
@Controller('exports')
export class ExportController {
  constructor(
    private readonly exports: ExportService,
    private readonly payrollMappings: PayrollMappingService,
  ) {}

  /** GoBD-Prüfexport der Stempel-Rohdaten im Zeitraum (nur Vorgesetzte/Administration). */
  @Post('gobd')
  @Roles('manager', 'admin', 'auditor')
  async gobd(
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('format') format?: string,
  ): Promise<ExportResult> {
    return this.exports.runGobd(
      isoDateSchema.parse(from),
      isoDateSchema.parse(to),
      formatSchema.parse(format),
    );
  }

  /**
   * Generischer Lohnexport (D3-Gerüst). C-11: nutzt das PERSISTIERTE
   * Lohnartenmapping des Mandanten (Admin-Pflege, kein Mapping im Request).
   * KEIN DATEV-Datensatzformat (CLAUDE.md §9) - nur generisches CSV.
   */
  @Post('payroll')
  // H-02: Lohndaten - Fuehrungskraefte sehen den Lohnexport NICHT.
  @Roles('admin')
  async payroll(
    @Query('from') from: string,
    @Query('to') to: string,
    // F-02: Exportziel aus der Adapter-Registry (Default: neutrales CSV).
    @Query('target') target?: string,
  ): Promise<ExportResult & { unmapped: Array<{ category: string; value: number }> }> {
    const parsedTarget = target
      ? z.string().regex(/^[a-z0-9_]+$/).parse(target)
      : 'generic_csv';
    return this.exports.runPayroll(isoDateSchema.parse(from), isoDateSchema.parse(to), parsedTarget);
  }

  /**
   * E-08: Kug-Nachweis - Soll-/Ist-Stunden je Mitarbeitendem und Monat.
   * Lohnrelevante Daten (H-02): nur admin. Keine eigene Kug-Berechnung.
   */
  @Post('kug-evidence')
  @Roles('admin')
  async kugEvidence(@Query('month') month: string): Promise<ExportResult> {
    return this.exports.runKugEvidence(z.string().regex(/^\d{4}-\d{2}$/).parse(month));
  }

  /** F-02: registrierte Exportziele (Adapter). */
  @Get('payroll-targets')
  @Roles('admin')
  async payrollTargets(): Promise<Array<{ id: string; label: string; fileExtension: string }>> {
    return listPayrollAdapters().map(({ id, label, fileExtension }) => ({ id, label, fileExtension }));
  }

  /** C-11: Lohnartenmapping des Mandanten (Kategorie -> Lohnart/Faktor). */
  @Get('payroll-mapping')
  @Roles('manager', 'admin')
  async listMapping(): Promise<PayrollMappingRow[]> {
    return this.payrollMappings.list();
  }

  /** C-11: Mapping-Eintrag anlegen/aktualisieren (ohne Deployment wirksam). */
  @Put('payroll-mapping')
  @Roles('admin')
  async setMapping(@Body() body: unknown): Promise<PayrollMappingRow> {
    return this.payrollMappings.set(setPayrollMappingSchema.parse(body));
  }

  /** C-11: Mapping-Eintrag entfernen (Kategorie erscheint wieder als unmapped). */
  @Delete('payroll-mapping/:category')
  @Roles('admin')
  async removeMapping(@Param('category') category: string): Promise<{ ok: true }> {
    await this.payrollMappings.remove(payrollCategorySchema.parse(category));
    return { ok: true };
  }

  /** Protokoll der durchgeführten Exporte (nur Vorgesetzte/Administration). */
  /** I-01: Rueckstellungs-Bewertungsbasis zum Stichtag (Lohndaten: nur Administration). */
  @Post('accruals')
  @Roles('admin')
  async accruals(@Body() body: unknown): Promise<ExportResult> {
    const input = z.object({ asOf: isoDateSchema }).parse(body);
    return this.exports.runAccruals(input.asOf);
  }

  @Get()
  @Roles('manager', 'admin', 'auditor')
  async list(): Promise<ExportJobRow[]> {
    return this.exports.list();
  }

  /** Ein Export inkl. aufbewahrtem Inhalt (F-05: Byte-Anker der Reproduzierbarkeit). */
  @Get(':id')
  @Roles('manager', 'admin', 'auditor')
  async get(@Param('id') id: string): Promise<ExportJobRow> {
    const job = await this.exports.getJob(z.string().uuid().parse(id));
    if (!job) throw new NotFoundException('Export nicht gefunden.');
    return job;
  }
}
