// Finding 42: Der OIDC-Zweig des TenantGuard setzte den Tenant-Kontext per
// enterWith NACH einem await - AsyncLocalStorage bindet dann an den
// Async-Frame des Guards, und weder nachfolgende Guards (RolesGuard) noch
// der Route-Handler sehen den Kontext. Dieser Test stellt den produktiven
// OIDC-Modus mit gemocktem TokenVerifier (echtes async via setImmediate)
// end-to-end nach: JEDER Endpunkt waere betroffen gewesen.
process.env.AUTH_MODE = 'oidc';

import { Controller, Get, Inject, type INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Roles } from '../src/auth/roles.decorator';
import { RolesGuard } from '../src/auth/roles.guard';
import { TokenVerifier } from '../src/auth/token-verifier';
import { TenantContextInterceptor } from '../src/common/tenant-context.interceptor';
import { TenantContextService } from '../src/common/tenant-context.service';
import { TenantGuard } from '../src/common/tenant.guard';

@Controller('context-probe')
class ContextProbeController {
  // Explizites @Inject: vitest/esbuild emittiert keine Decorator-Metadata.
  constructor(
    @Inject(TenantContextService) private readonly tenantContext: TenantContextService,
  ) {}

  /** Exakt das Muster der Produktiv-Controller: Rollen-Guard + Kontext-Zugriff. */
  @Get()
  @Roles('admin')
  read(): Record<string, unknown> {
    const ctx = this.tenantContext.require();
    return { tenantId: ctx.tenantId, userId: ctx.userId, roles: ctx.roles };
  }
}

/**
 * Verifiziert "erfolgreich", aber ueber eine Timer-Continuation wie echtes
 * Netzwerk-I/O (JWKS-Abruf). Entscheidend: Ein setImmediate-await
 * reproduziert den Kontextverlust NICHT (Microtask-Kette teilt die
 * Async-Resource); Timer- und Socket-Continuations (setTimeout, pg,
 * HTTPS) verlieren einen per enterWith gesetzten Kontext deterministisch.
 */
const tokenVerifierStub = {
  verify: async () => {
    await new Promise((resolve) => setTimeout(() => resolve(undefined), 2));
    return {
      sub: 'oidc-user-1',
      tenant_id: 'itest-oidc',
      realm_access: { roles: ['admin'] },
    };
  },
};

let app: INestApplication;
let baseUrl: string;
// Zweite App OHNE RolesGuard: die enterWith-Propagation haengt von der
// exakten Async-Kette ab (mit zweitem Guard kam der Kontext teils zufaellig
// durch) - dieses Szenario verliert ihn vor dem Fix deterministisch.
let soloApp: INestApplication;
let soloBaseUrl: string;

async function bootstrap(withRolesGuard: boolean): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [ContextProbeController],
    providers: [TenantContextService],
  }).compile();
  const application = moduleRef.createNestApplication({ logger: false });
  // Instanzen statt Klassen-Enhancer: vitest/esbuild emittiert keine
  // design:paramtypes, Nest wuerde die Guards sonst argumentlos bauen.
  // Gleiche Klassen und Reihenfolge wie produktiv.
  const tenantContext = application.get(TenantContextService);
  const guards = [
    new TenantGuard(tenantContext, tokenVerifierStub as unknown as TokenVerifier),
    ...(withRolesGuard ? [new RolesGuard(new Reflector(), tenantContext)] : []),
  ];
  application.useGlobalGuards(...guards);
  // Wie produktiv (tenant.module APP_INTERCEPTOR): synchroner Kontext-Setzer.
  application.useGlobalInterceptors(new TenantContextInterceptor(tenantContext));
  await application.listen(0);
  return application;
}

function urlOf(application: INestApplication): string {
  const address = application.getHttpServer().address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  app = await bootstrap(true);
  baseUrl = urlOf(app);
  soloApp = await bootstrap(false);
  soloBaseUrl = urlOf(soloApp);
});

afterAll(async () => {
  await app.close();
  await soloApp.close();
});

describe('Finding 42: Tenant-Kontext im OIDC-Modus (async Token-Verify)', () => {
  it('RolesGuard und Handler sehen den Kontext aus dem verifizierten Token', async () => {
    const res = await fetch(`${baseUrl}/context-probe`, {
      headers: { authorization: 'Bearer stub-token' },
    });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toEqual({
      tenantId: 'itest-oidc',
      userId: 'oidc-user-1',
      roles: ['admin'],
    });
  });

  it('Handler sieht den Kontext auch OHNE zwischengeschalteten RolesGuard', async () => {
    const res = await fetch(`${soloBaseUrl}/context-probe`, {
      headers: { authorization: 'Bearer stub-token' },
    });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toEqual({
      tenantId: 'itest-oidc',
      userId: 'oidc-user-1',
      roles: ['admin'],
    });
  });

  it('ohne Bearer-Token wird abgewiesen (401)', async () => {
    const res = await fetch(`${baseUrl}/context-probe`);
    expect(res.status).toBe(401);
  });
});
