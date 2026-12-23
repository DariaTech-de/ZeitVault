import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { absenceDecisionSchema, absenceTypeConfigSchema, createAbsenceRequestSchema } from '@zeitvault/types';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TenantGuard } from '../common/tenant.guard';
import type { ApproverDelegationRow, AbsenceRequestRow } from '../db/schema';
import { type EffectiveAbsenceTypePolicy, AbsencePolicyService } from './absence-policy.service';
import { AbsenceService } from './absence.service';
import { DelegationService } from './delegation.service';
import { type EscalationResult, EscalationService } from './escalation.service';

@ApiTags('Abwesenheiten')
@ApiBearerAuth()
@UseGuards(TenantGuard, RolesGuard)
@Controller('absences')
export class AbsenceController {
  constructor(
    private readonly absence: AbsenceService,
    private readonly policies: AbsencePolicyService,
    private readonly delegations: DelegationService,
    private readonly escalation: EscalationService,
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
  /** E-09: Vertretung anlegen (der Delegierende ist der angemeldete Genehmiger). */
  @Post('delegations')
  @Roles('manager', 'admin')
  async createDelegation(@Body() body: unknown): Promise<ApproverDelegationRow> {
    const input = z
      .object({
        delegateId: z.string().uuid(),
        validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        validTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .parse(body);
    return this.delegations.create(input);
  }

  @Get('delegations')
  @Roles('manager', 'admin')
  async listDelegations(): Promise<ApproverDelegationRow[]> {
    return this.delegations.list();
  }

  @Post('delegations/:id/revoke')
  @Roles('manager', 'admin')
  async revokeDelegation(@Param('id') id: string): Promise<ApproverDelegationRow> {
    return this.delegations.revoke(z.string().uuid().parse(id));
  }

  /** E-09: Eskalationslauf offener Posten (Antraege + unaufgeloeste Schichten). */
  @Post('escalations/run')
  @Roles('manager', 'admin')
  async runEscalation(@Body() body: unknown): Promise<EscalationResult> {
    const input = z
      .object({ olderThanDays: z.number().int().min(1).max(60).default(7) })
      .parse(body ?? {});
    return this.escalation.run(input);
  }

  // E-09: approve/reject sind fuer alle Authentifizierten erreichbar; der
  // Service erzwingt Genehmiger-Rolle ODER aktive Delegation (Vertretung).
  @Post(':id/approve')
  @Roles('employee', 'manager', 'admin')
  async approve(@Param('id') id: string, @Body() body: unknown): Promise<AbsenceRequestRow> {
    const { note } = absenceDecisionSchema.parse(body ?? {});
    return this.absence.decide({ id, action: 'approve', note });
  }

  /** Antrag ablehnen (nur Vorgesetzte/Administration). */
  @Post(':id/reject')
  @Roles('employee', 'manager', 'admin')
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
