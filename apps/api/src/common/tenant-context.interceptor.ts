import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import {
  TENANT_CONTEXT_KEY,
  TenantContextService,
  type TenantContextRequest,
} from './tenant-context.service';

/**
 * Setzt den von einem Guard (TenantGuard, ScimTokenGuard) verifizierten und
 * am Request abgelegten Tenant-Kontext SYNCHRON unmittelbar vor dem
 * Route-Handler (Finding 42: enterWith nach einem await im Guard erreicht
 * den Handler nicht zuverlaessig). Global registriert (tenant.module);
 * Routen ohne Guard-Kontext (z. B. /health) bleiben unberuehrt.
 */
@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(private readonly tenantContext: TenantContextService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const request = context.switchToHttp().getRequest<TenantContextRequest>();
      const stored = request[TENANT_CONTEXT_KEY];
      if (stored) {
        this.tenantContext.enterWith(stored);
      }
    }
    return next.handle();
  }
}
