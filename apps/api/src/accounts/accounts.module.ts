import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ExportModule } from '../export/export.module';
import { RulesModule } from '../rules/rules.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';

@Module({
  imports: [AuditModule, ExportModule, RulesModule],
  controllers: [AccountsController],
  providers: [AccountsService],
})
export class AccountsModule {}
