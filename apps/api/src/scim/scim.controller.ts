import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  SCIM_ENTERPRISE_SCHEMA,
  type ScimListResponse,
  ScimService,
  type ScimUserResource,
} from './scim.service';
import { ScimContextInterceptor } from './scim-context.interceptor';
import { ScimTokenGuard } from './scim-token.guard';

const createUserSchema = z
  .object({
    userName: z.string().min(1).max(128),
    displayName: z.string().min(1).max(200).optional(),
    externalId: z.string().min(1).max(128).optional(),
    active: z.boolean().optional(),
    employeeNumber: z.string().min(1).max(64).optional(),
    [SCIM_ENTERPRISE_SCHEMA]: z
      .object({ employeeNumber: z.string().min(1).max(64).optional() })
      .optional(),
  })
  .passthrough();

const patchSchema = z.object({
  Operations: z
    .array(
      z
        .object({ op: z.string(), path: z.string().optional(), value: z.unknown().optional() })
        .passthrough(),
    )
    .min(1),
});

/**
 * J-03: SCIM-2.0-Endpunkte fuer Entra ID / AD. Authentifizierung ueber den
 * mandantengebundenen SCIM-Bearer-Token (eigener Guard, kein
 * Nutzer-Rollenmodell - in der H-02-Matrix bewusst als '*' gefuehrt).
 */
@ApiTags('SCIM-Provisioning')
@UseGuards(ScimTokenGuard)
@UseInterceptors(ScimContextInterceptor)
@Controller('scim/v2')
export class ScimController {
  constructor(private readonly scim: ScimService) {}

  /** Faehigkeiten des SCIM-Endpunkts (Entra prueft dies beim Einrichten). */
  @Get('ServiceProviderConfig')
  serviceProviderConfig(): Record<string, unknown> {
    return {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [
        {
          type: 'oauthbearertoken',
          name: 'Bearer-Token',
          description: 'Mandantengebundenes SCIM-Token (Admin-Verwaltung).',
        },
      ],
    };
  }

  @Get('Users')
  async list(
    @Query('filter') filter?: string,
    @Query('startIndex') startIndex?: string,
    @Query('count') count?: string,
  ): Promise<ScimListResponse> {
    return this.scim.listUsers(
      filter,
      startIndex ? z.coerce.number().int().min(1).parse(startIndex) : 1,
      count ? z.coerce.number().int().min(0).max(200).parse(count) : 100,
    );
  }

  @Get('Users/:id')
  async get(@Param('id') id: string): Promise<ScimUserResource> {
    return this.scim.getUser(z.string().uuid().parse(id));
  }

  @Post('Users')
  @HttpCode(201)
  async create(@Body() body: unknown): Promise<ScimUserResource> {
    const input = createUserSchema.parse(body);
    return this.scim.createUser({
      userName: input.userName,
      displayName: input.displayName,
      externalId: input.externalId,
      active: input.active,
      employeeNumber: input.employeeNumber ?? input[SCIM_ENTERPRISE_SCHEMA]?.employeeNumber,
    });
  }

  @Patch('Users/:id')
  async patch(@Param('id') id: string, @Body() body: unknown): Promise<ScimUserResource> {
    const input = patchSchema.parse(body);
    return this.scim.patchUser(z.string().uuid().parse(id), input.Operations);
  }

  /** Deaktiviert nur (left_at) - KEIN Hard-Delete (Kern-Invariante 4). */
  @Delete('Users/:id')
  @HttpCode(204)
  async remove(@Param('id') id: string): Promise<void> {
    await this.scim.deleteUser(z.string().uuid().parse(id));
  }
}
