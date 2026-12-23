import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { setVacationProfileSchema, vacationSettingsSchema } from '@zeitvault/types';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TenantGuard } from '../common/tenant.guard';
import type { EmployeeVacationProfileRow, VacationNoticeRow } from '../db/schema';
import { type VacationSummary, VacationService } from './vacation.service';

const uuidSchema = z.string().uuid();
const yearSchema = z.coerce.number().int().min(2000).max(2100);

/** Urlaubskonto (E-01..E-03): Anspruch, genommene Tage, Uebertrag. */
@ApiTags('Urlaub')
@ApiBearerAuth()
@UseGuards(TenantGuard, RolesGuard)
@Controller('vacation')
export class VacationController {
  constructor(private readonly vacation: VacationService) {}

  /** Urlaubskonto eines Mitarbeitenden fuer ein Jahr. */
  @Get('summary')
  async summary(
    @Query('employeeId') employeeId: string,
    @Query('year') year: string,
  ): Promise<VacationSummary> {
    return this.vacation.summary(uuidSchema.parse(employeeId), yearSchema.parse(year));
  }

  /** Urlaubsprofil (Wochenverteilung) setzen - nur Administration. */
  @Put('profile')
  @Roles('admin')
  async setProfile(@Body() body: unknown): Promise<EmployeeVacationProfileRow> {
    return this.vacation.setProfile(setVacationProfileSchema.parse(body));
  }

  /** E-03: Uebertragsstichtag lesen. */
  @Get('settings')
  @Roles('manager', 'admin')
  async settings(): Promise<{ carryoverDeadline: string }> {
    return { carryoverDeadline: await this.vacation.carryoverDeadline() };
  }

  /** E-03: Uebertragsstichtag setzen - nur Administration. */
  @Put('settings')
  @Roles('admin')
  async setSettings(@Body() body: unknown): Promise<{ carryoverDeadline: string }> {
    const input = vacationSettingsSchema.parse(body);
    await this.vacation.setSettings(input);
    return { carryoverDeadline: input.carryoverDeadline };
  }

  /**
   * E-04: Hinweise auf Resturlaub automatisiert versenden (Inbox-Zustellung,
   * revisionssicherer Nachweis je Hinweis) - nur Administration.
   */
  @Post('notices')
  @Roles('admin')
  async sendNotices(@Body() body: unknown): Promise<VacationNoticeRow[]> {
    const { year } = z.object({ year: yearSchema }).parse(body);
    return this.vacation.sendNotices(year);
  }

  /** Platzhalter, damit :employeeId-Varianten nicht mit 'summary' kollidieren. */
  @Get(':employeeId/:year')
  async summaryByPath(
    @Param('employeeId') employeeId: string,
    @Param('year') year: string,
  ): Promise<VacationSummary> {
    return this.vacation.summary(uuidSchema.parse(employeeId), yearSchema.parse(year));
  }
}
