import { Module } from '@nestjs/common';
import { AuditOutboxRelay } from './audit-outbox.relay';
import { AuditClient } from './audit.client';

@Module({
  providers: [AuditClient, AuditOutboxRelay],
  exports: [AuditClient],
})
export class AuditModule {}
