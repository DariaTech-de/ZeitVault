import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AbsenceController } from './absence.controller';
import { AbsencePolicyService } from './absence-policy.service';
import { AbsenceService } from './absence.service';

@Module({
  imports: [AuditModule],
  controllers: [AbsenceController],
  providers: [AbsenceService, AbsencePolicyService],
  exports: [AbsencePolicyService],
})
export class AbsenceModule {}
