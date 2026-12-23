import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { absenceDecisionSchema, absenceTypeConfigSchema, createAbsenceRequestSchema } from '@zeitvault/types';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TenantGuard } from '../common/tenant.guard';
import type { AbsenceRequestRow } from '../db/schema';
import { type EffectiveAbsenceTypePolicy, AbsencePolicyService } from './absence-policy.service';
import { AbsenceService } from './absence.service';

@ApiTags('Abwesenheiten')
@ApiBearerAuth()
@UseGuards(TenantGuard, RolesGuard)
@Controller('absences')
export class AbsenceController {
  constructor(
    private readonly absence: AbsenceService,
    private readonly policies: AbsencePolicyService,
  ) {}

  /** E-07: Abwesenheitsarten mit wirksamen Flags (Default oder Override). */
  @Get('types')
  async listTypes(): Promise<EffectiveAbsenceTypePolicy[]> {
    return this.policies.list();
  }

  /** E-07: Flags einer Art mandantenweit setzen (nur Administration). */
  @Post('types')
  @Roles('admin')
  async setType(@Body() body: unknown): Promise<EffectiveAbsenceTypePolicy> {
    return this.policies.set(absenceTypeConfigSchema.parse(body));
  }

  /** Abwesenheitsantrag stellen. */
  @Post()
  async create(@Body() body: unknown): Promise<AbsenceRequestRow> {
    const input = createAbsenceRequestSchema.parse(body);
    return this.absence.createRequest(input);
  }

  /** Antrag genehmigen (nur Vorgesetzte/Administration). */
  @Post(':id/approve')
  @Roles('manager', 'admin')
  async approve(@Param('id') id: string, @Body() body: unknown): Promise<AbsenceRequestRow> {
    const { note } = absenceDecisionSchema.parse(body ?? {});
    return this.absence.decide({ id, action: 'approve', note });
  }

  /** Antrag ablehnen (nur Vorgesetzte/Administration). */
  @Post(':id/reject')
  @Roles('manager', 'admin')
  async reject(@Param('id') id: string, @Body() body: unknown): Promise<AbsenceRequestRow> {
    const { note } = absenceDecisionSchema.parse(body ?? {});
    return this.absence.decide({ id, action: 'reject', note });
  }

  /** Antrag stornieren (eigener Antrag oder Vorgesetzte/Administration). */
  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @Body() body: unknown): Promise<AbsenceRequestRow> {
    const { note } = absenceDecisionSchema.parse(body ?? {});
    return this.absence.decide({ id, action: 'cancel', note });
  }

  /** Antraege auflisten (optional je Mitarbeitenden ?employeeId=...). */
  @Get()
  async list(@Query('employeeId') employeeId?: string): Promise<AbsenceRequestRow[]> {
    return this.absence.list(employeeId);
  }
}
