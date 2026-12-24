import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  TENANT_CONTEXT_KEY,
  type TenantContextRequest,
} from '../common/tenant-context.service';
import { ScimService } from './scim.service';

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
    const request = context.switchToHttp().getRequest<TenantContextRequest>();
    const authorization = request.header('authorization');
    if (authorization === undefined || !authorization.startsWith('Bearer ')) {
      throw new UnauthorizedException('SCIM-Bearer-Token erforderlich.');
    }
    const resolved = await this.scim.verifyToken(authorization.slice('Bearer '.length));
    if (!resolved) {
      throw new UnauthorizedException('Ungueltiges oder widerrufenes SCIM-Token.');
    }
    // Finding 42: enterWith nach einem await propagiert nicht zuverlaessig.
    // Der Kontext wird am Request abgelegt; der globale
    // TenantContextInterceptor setzt ihn SYNCHRON vor dem Handler.
    request[TENANT_CONTEXT_KEY] = {
      tenantId: resolved.tenantId,
      userId: 'scim-client',
      roles: ['scim'],
    };
    return true;
  }
}
