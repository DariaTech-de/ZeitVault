import 'reflect-metadata';
// Telemetrie zuerst initialisieren (vor allen instrumentierten Modulen).
import './telemetry';
import { VERSION_NEUTRAL, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createRequire } from 'node:module';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { ZodExceptionFilter } from './common/zod-exception.filter';
import { loadEnv } from './config/env';

/** Version der API aus package.json (eine Quelle der Wahrheit, J-04). */
function apiPackageVersion(): string {
  const require = createRequire(__filename);
  const pkg = require('../package.json') as { version?: string };
  return pkg.version ?? '0.0.0';
}

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  // Standard-Body-Parser deaktivieren und JSON mit hoeherem Limit registrieren:
  // Foto-Uploads (Base64, Bild bis 2 MiB) sprengen das Express-Default von
  // 100 kB; 4 MB deckt den Base64-Overhead ab. Die API ist reines JSON.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  app.useBodyParser('json', { limit: '4mb' });
  app.setGlobalPrefix('api');
  // J-04: offene, VERSIONIERTE API. Kanonisch ist /api/v1/...; Aufrufe ohne
  // Versionssegment bleiben als Kompatibilitaets-Alias bedienbar und werden
  // mit Einfuehrung von v2 abgekuendigt (docs/api/VERSIONIERUNG.md).
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: [VERSION_NEUTRAL, '1'],
  });
  app.useGlobalFilters(new ZodExceptionFilter());
  // CORS für Web-/Mobile-Frontends. Explizite Ursprünge in Produktion (env);
  // ohne Konfiguration wird der anfragende Ursprung reflektiert (nur lokal).
  app.enableCors({
    origin: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : true,
    credentials: true,
  });

  const config = new DocumentBuilder()
    .setTitle('ZeitVault API')
    .setDescription(
      'Enterprise-Zeiterfassung - externe REST-API (OpenAPI). Intern: tRPC. ' +
        'Kanonische Pfade unter /api/v1; Versionierungs-/Deprecation-Politik: docs/api/VERSIONIERUNG.md.',
    )
    .setVersion(apiPackageVersion())
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(env.PORT);
}

void bootstrap();
