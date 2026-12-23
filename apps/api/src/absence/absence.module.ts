import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { RulesModule } from '../rules/rules.module';
import { WorkLocationModule } from '../work-location/work-location.module';
import { AbsenceController } from './absence.controller';
import { AbsencePolicyService } from './absence-policy.service';
import { AbsenceService } from './absence.service';
import { DelegationService } from './delegation.service';
import { EscalationService } from './escalation.service';

@Module({
  imports: [AuditModule, WorkLocationModule, RulesModule],
  controllers: [AbsenceController],
  providers: [AbsenceService, AbsencePolicyService, DelegationService, EscalationService],
  exports: [AbsencePolicyService],
})
export class AbsenceModule {}
