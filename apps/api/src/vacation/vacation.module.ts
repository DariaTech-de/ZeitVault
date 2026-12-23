import { Module } from '@nestjs/common';
import { AbsenceModule } from '../absence/absence.module';
import { AuditModule } from '../audit/audit.module';
import { WorkLocationModule } from '../work-location/work-location.module';
import { VacationController } from './vacation.controller';
import { VacationService } from './vacation.service';

@Module({
  imports: [AuditModule, WorkLocationModule, AbsenceModule],
  controllers: [VacationController],
  providers: [VacationService],
  exports: [VacationService],
})
export class VacationModule {}
