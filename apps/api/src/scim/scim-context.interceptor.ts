import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  UnauthorizedException,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { TenantContextService } from '../common/tenant-context.service';
import { SCIM_CONTEXT_KEY, type ScimRequest } from './scim-token.guard';

/**
 * Setzt den vom ScimTokenGuard verifizierten Tenant-Kontext SYNCHRON vor dem
 * Route-Handler (enterWith nach einem await im Guard erreicht den Handler
 * nicht). Ohne Kontext wird abgewiesen (Kern-Invariante 3).
 */
@Injectable()
export class ScimContextInterceptor implements NestInterceptor {
  constructor(private readonly tenantContext: TenantContextService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<ScimRequest>();
    const scimContext = request[SCIM_CONTEXT_KEY];
    if (!scimContext) {
      throw new UnauthorizedException('Kein SCIM-Kontext im Request.');
    }
    this.tenantContext.enterWith(scimContext);
    return next.handle();
  }
}
