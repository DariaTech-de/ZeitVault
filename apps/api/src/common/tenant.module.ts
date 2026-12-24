import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { RolesGuard } from '../auth/roles.guard';
import { TokenVerifier } from '../auth/token-verifier';
import { TenantContextInterceptor } from './tenant-context.interceptor';
import { TenantContextService } from './tenant-context.service';
import { TenantGuard } from './tenant.guard';

@Global()
@Module({
  providers: [
    TenantContextService,
    TokenVerifier,
    TenantGuard,
    RolesGuard,
    // Finding 42: setzt den von Guards verifizierten Kontext synchron vor
    // jedem Handler (enterWith nach await propagiert nicht zuverlaessig).
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
  ],
  exports: [TenantContextService, TokenVerifier, TenantGuard, RolesGuard],
})
export class TenantModule {}
