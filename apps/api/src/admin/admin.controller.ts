import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { createEmployeeSchema } from '@zeitvault/types';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantGuard } from '../common/tenant.guard';
import type { EmployeeRow, OrgUnitRow } from '../db/schema';
import { decodePhotoUpload } from '../media/photo';
import { AdminService, type EmployeeSummary } from './admin.service';
import { type AnalyticsSettings, AnalyticsSettingsService } from './analytics-settings.service';
import { type DashboardData, DashboardService } from './dashboard.service';

const uuidSchema = z.string().uuid();

@ApiTags('Verwaltung')
@ApiBearerAuth()
@UseGuards(TenantGuard, RolesGuard)
@Controller('admin')
export class AdminController {
  constructor(

    private readonly tenantContext: TenantContextService,
    private readonly admin: AdminService,
    private readonly dashboard: DashboardService,
      private readonly analytics: AnalyticsSettingsService,
  ) {}

  /** Beispiel-Endpunkt ausschliesslich fuer Administratoren (RBAC-Nachweis). */
  @Get('overview')
  @Roles('admin')
  overview(): { tenantId: string; roles: string[] } {
    const ctx = this.tenantContext.require();
    return { tenantId: ctx.tenantId, roles: ctx.roles };
  }

  /** Aggregierte Kennzahlen für das Dashboard (Vorgesetzte/Administration). */
  /** H-01: Auswertungsverbot lesen (BetrVG Paragraf 87 Abs. 1 Nr. 6). */
  @Get('analytics-settings')
  @Roles('admin')
  async analyticsSettings(): Promise<AnalyticsSettings> {
    return this.analytics.get();
  }

  /** H-01: Auswertungsverbot setzen - mitbestimmungspflichtig, auditiert. */
  @Put('analytics-settings')
  @Roles('admin')
  async setAnalyticsSettings(@Body() body: unknown): Promise<AnalyticsSettings> {
    const input = z.object({ individualEvaluation: z.boolean() }).parse(body);
    return this.analytics.set(input);
  }

  /** I-02: Organisationseinheiten (Report-Filter). */
  @Get('org-units')
  @Roles('admin', 'manager')
  async orgUnits(): Promise<OrgUnitRow[]> {
    return this.admin.listOrgUnits();
  }

  @Post('org-units')
  @Roles('admin')
  async createOrgUnit(@Body() body: unknown): Promise<OrgUnitRow> {
    const input = z.object({ name: z.string().min(1).max(200) }).parse(body);
    return this.admin.createOrgUnit(input);
  }

  @Put('employees/:id/org-unit')
  @Roles('admin')
  async assignOrgUnit(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    const input = z.object({ orgUnitId: z.string().uuid().nullable() }).parse(body);
    return this.admin.assignOrgUnit(uuidSchema.parse(id), input.orgUnitId);
  }

  @Get('dashboard')
  @Roles('manager', 'admin')
  async getDashboard(): Promise<DashboardData> {
    return this.dashboard.getDashboard();
  }

  /** Mitarbeitende des Mandanten (nur Administration). */
  @Get('employees')
  @Roles('admin')
  async employees(): Promise<EmployeeSummary[]> {
    return this.admin.listEmployees();
  }

  /** Mitarbeitenden anlegen (nur Administration) – belegt einen Lizenz-Sitzplatz. */
  @Post('employees')
  @Roles('admin')
  async createEmployee(@Body() body: unknown): Promise<EmployeeRow> {
    return this.admin.createEmployee(createEmployeeSchema.parse(body));
  }

  /** Anzeigefoto eines Mitarbeitenden setzen/ersetzen (Base64-Upload). */
  /** G-01: Stammdaten-Aenderung mit alt->neu-Diff im Audit-Trail. */
  @Put('employees/:id')
  @Roles('admin')
  async updateEmployee(@Param('id') id: string, @Body() body: unknown): Promise<EmployeeRow> {
    const input = z
      .object({
        displayName: z.string().min(1).max(200).optional(),
        hourlyBaseWageCents: z.number().int().min(0).nullable().optional(),
        nightWorker: z.boolean().optional(),
        birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        hiredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        leftAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        workTimeModelId: z.string().uuid().nullable().optional(),
        costCenter: z.string().min(1).max(32).nullable().optional(),
      })
      .parse(body);
    return this.admin.updateEmployee(uuidSchema.parse(id), input);
  }

  @Put('employees/:id/photo')
  @Roles('admin')
  async setPhoto(@Param('id') id: string, @Body() body: unknown): Promise<{ ok: true }> {
    const { contentType, data } = decodePhotoUpload(body);
    await this.admin.setPhoto(uuidSchema.parse(id), contentType, data);
    return { ok: true };
  }

  /** Anzeigefoto eines Mitarbeitenden abrufen (Bytes). */
  @Get('employees/:id/photo')
  @Roles('manager', 'admin')
  async getPhoto(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const photo = await this.admin.getPhoto(uuidSchema.parse(id));
    if (!photo) throw new NotFoundException('Kein Foto hinterlegt.');
    res.setHeader('Content-Type', photo.contentType);
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.send(photo.data);
  }

  /** Anzeigefoto eines Mitarbeitenden entfernen. */
  @Delete('employees/:id/photo')
  @Roles('admin')
  async deletePhoto(@Param('id') id: string): Promise<{ ok: true }> {
    await this.admin.deletePhoto(uuidSchema.parse(id));
    return { ok: true };
  }
}
