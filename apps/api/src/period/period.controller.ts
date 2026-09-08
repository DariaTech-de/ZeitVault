import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TenantGuard } from '../common/tenant.guard';
import type { PayrollPeriodRow } from '../db/schema';
import { PeriodService } from './period.service';

const periodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Erwartet YYYY-MM');
const freezeBodySchema = z.object({
  /**
   * E-09: dokumentierte Entscheidung, falls trotz offener Antraege
   * eingefroren wird; ohne offene Antraege nicht erforderlich.
   */
  openItemsDecision: z.string().min(10).max(2000).optional(),
});

/** Abrechnungsperioden mit Freigabekette MA -> FK -> HR (F-03, ADR-0020). */
@ApiTags('Perioden')
@ApiBearerAuth()
@UseGuards(TenantGuard, RolesGuard)
@Controller('periods')
export class PeriodController {
  constructor(private readonly periods: PeriodService) {}

  @Get()
  @Roles('manager', 'admin')
  async list(): Promise<PayrollPeriodRow[]> {
    return this.periods.list();
  }

  /** Stufe 1: Mitarbeiter-Freigabe der Periode. */
  @Post(':period/approve-employee')
  async approveEmployee(@Param('period') period: string): Promise<PayrollPeriodRow> {
    return this.periods.approveEmployee(periodSchema.parse(period));
  }

  /** Stufe 2: Fuehrungskraft-Freigabe. */
  @Post(':period/approve-manager')
  @Roles('manager', 'admin')
  async approveManager(@Param('period') period: string): Promise<PayrollPeriodRow> {
    return this.periods.approveManager(periodSchema.parse(period));
  }

  /** Stufe 3: HR/Payroll friert ein (harter Cut-off; DB-Sperre, F-03). */
  @Post(':period/freeze')
  @Roles('admin')
  async freeze(@Param('period') period: string, @Body() body: unknown): Promise<PayrollPeriodRow> {
    const input = freezeBodySchema.parse(body ?? {});
    return this.periods.freeze(periodSchema.parse(period), input.openItemsDecision);
  }
}
