import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Roles } from '../auth/roles.decorator';
import { TenantGuard } from '../common/tenant.guard';
import { ScimService } from './scim.service';

/**
 * J-03: Verwaltung der SCIM-Zugaenge (Rechteaenderung -> auditiert,
 * Kern-Invariante 2). Das Token wird genau EINMAL im Klartext
 * zurueckgegeben und nur als Hash gespeichert.
 */
@ApiTags('SCIM-Provisioning')
@UseGuards(TenantGuard)
@Controller('admin/scim-tokens')
export class ScimTokenController {
  constructor(private readonly scim: ScimService) {}

  @Post()
  @Roles('admin')
  async create(@Body() body: unknown): Promise<{ id: string; token: string }> {
    const input = z.object({ label: z.string().min(1).max(200) }).parse(body);
    return this.scim.createToken(input.label);
  }

  @Get()
  @Roles('admin')
  async list(): Promise<Array<{ id: string; label: string; createdAt: Date; revokedAt: Date | null }>> {
    return this.scim.listTokens();
  }

  @Post(':id/revoke')
  @Roles('admin')
  @HttpCode(204)
  async revoke(@Param('id') id: string): Promise<void> {
    await this.scim.revokeToken(z.string().uuid().parse(id));
  }
}
