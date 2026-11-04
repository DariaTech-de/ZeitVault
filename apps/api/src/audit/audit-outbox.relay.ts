import { Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { AuditClient } from './audit.client';

/** Relay-Intervall: kurz genug fuer zeitnahe Nachlieferung, ohne Last zu erzeugen. */
const RELAY_INTERVAL_MS = 10_000;

/**
 * Hintergrund-Relay der Audit-Outbox (ADR-0021): versendet periodisch
 * liegengebliebene Ereignisse in seq-Reihenfolge an den Ledger. Der
 * Normalbetrieb laeuft ueber den Sofortversand in `append`; dieses Relay ist
 * die Nachlieferung nach Stoerungen und nach atomar gekoppelten Eintraegen
 * (`append(event, tx)`).
 */
@Injectable()
export class AuditOutboxRelay implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AuditOutboxRelay.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly client: AuditClient) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.client.drainOnce().catch((err) => {
        this.logger.warn(
          `Outbox-Relay-Lauf fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, RELAY_INTERVAL_MS);
    this.timer.unref?.();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
