import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { TenantContext } from '@zeitvault/types';
import { ScimService } from './scim.service';

/** Request-Feld, ueber das der Guard den Kontext an den Interceptor reicht. */
export const SCIM_CONTEXT_KEY = 'zeitvaultScimContext';

export type ScimRequest = Request & { [SCIM_CONTEXT_KEY]?: TenantContext };

/**
 * J-03: Authentifizierung des SCIM-Clients (Entra ID / AD) ueber ein
 * mandantengebundenes Bearer-Token - KEIN Nutzer-Rollenmodell: der Kontext
 * laeuft als technischer Akteur 'scim-client' (Audit-Trail) mit dem aus dem
 * Token aufgeloesten Mandanten (RLS, Kern-Invariante 3).
 */
@Injectable()
export class ScimTokenGuard implements CanActivate {
  constructor(private readonly scim: ScimService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ScimRequest>();
    const authorization = request.header('authorization');
    if (authorization === undefined || !authorization.startsWith('Bearer ')) {
      throw new UnauthorizedException('SCIM-Bearer-Token erforderlich.');
    }
    const resolved = await this.scim.verifyToken(authorization.slice('Bearer '.length));
    if (!resolved) {
      throw new UnauthorizedException('Ungueltiges oder widerrufenes SCIM-Token.');
    }
    // enterWith NACH einem await propagiert nicht zum Route-Handler
    // (AsyncLocalStorage bindet an den Async-Frame des Guards). Der Kontext
    // wird daher am Request abgelegt; der ScimContextInterceptor setzt ihn
    // SYNCHRON unmittelbar vor dem Handler.
    request[SCIM_CONTEXT_KEY] = {
      tenantId: resolved.tenantId,
      userId: 'scim-client',
      roles: ['scim'],
    };
    return true;
  }
}
