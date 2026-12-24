import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { RulesModule } from '../rules/rules.module';
import { VacationModule } from '../vacation/vacation.module';
import { WorkLocationModule } from '../work-location/work-location.module';
import { ExportController } from './export.controller';
import { ExportService } from './export.service';
import { PayrollMappingService } from './payroll-mapping.service';

@Module({
  imports: [AuditModule, WorkLocationModule, RulesModule, VacationModule],
  controllers: [ExportController],
  providers: [ExportService, PayrollMappingService],
  exports: [ExportService],
})
export class ExportModule {}
