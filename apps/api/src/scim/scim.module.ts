import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ScimController } from './scim.controller';
import { ScimService } from './scim.service';
import { ScimTokenController } from './scim-token.controller';
import { ScimTokenGuard } from './scim-token.guard';

@Module({
  imports: [AuditModule],
  controllers: [ScimController, ScimTokenController],
  providers: [ScimService, ScimTokenGuard],
})
export class ScimModule {}
