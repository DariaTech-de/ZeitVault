import { Inject, Injectable, Logger } from '@nestjs/common';
import { asc, eq, isNull, sql } from 'drizzle-orm';
import type { AppendAuditEvent } from '@zeitvault/types';
import { loadEnv } from '../config/env';
import { auditOutbox } from '../db/schema';
import { DB, type Database } from '../db/tokens';

/** Laufende Geschaeftstransaktion (fuer die atomare Outbox-Kopplung). */
export type AuditTx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Audit-Versand ueber eine DURABLE OUTBOX (ADR-0021, Kern-Invariante 2):
 * `append` persistiert das Ereignis zuerst in `audit_outbox` (gleiche DB wie
 * die Geschaeftsdaten) - erst wenn DAS fehlschlaegt, wirft es. Der Versand an
 * den getrennten Ledger-Service (ADR-0006, Vertrauensgrenze per HTTP) laeuft
 * entkoppelt in strikter seq-Reihenfolge: im Normalbetrieb sofort
 * (Best-Effort nach dem Einfuegen), bei Stoerung durch das Relay
 * (AuditOutboxRelay) mit Wiederholung. Zustellung ist "mindestens einmal";
 * der manipulationsevidente Trail entsteht ausschliesslich im Ledger.
 *
 * Mit `append(event, tx)` wird die Outbox-Zeile IN der uebergebenen
 * Geschaeftstransaktion geschrieben (atomar; schliesst das Crash-Fenster
 * zwischen Commit und append). Versand dann ausschliesslich durch das Relay -
 * nie vor dem Commit.
 */
@Injectable()
export class AuditClient {
  private readonly logger = new Logger(AuditClient.name);

  constructor(@Inject(DB) private readonly db: Database) {}

  private get baseUrl(): string {
    return loadEnv().LEDGER_URL;
  }

  async append(event: AppendAuditEvent, tx?: AuditTx): Promise<void> {
    if (tx) {
      // Atomar mit der Geschaeftstransaktion; app.tenant_id ist dort gesetzt.
      await tx.insert(auditOutbox).values({ tenantId: event.tenantId, event });
      return;
    }
    await this.db.transaction(async (own) => {
      await own.execute(sql`select set_config('app.tenant_id', ${event.tenantId}, true)`);
      await own.insert(auditOutbox).values({ tenantId: event.tenantId, event });
    });
    // Best-Effort-Sofortversand: haelt den Ledger im Normalbetrieb nahezu in
    // Echtzeit; bei Stoerung bleibt die Zeile fuer das Relay liegen.
    try {
      await this.drainOnce();
    } catch (err) {
      this.logger.warn(
        `Audit-Sofortversand fehlgeschlagen; Relay liefert nach: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Versendet unversandte Outbox-Zeilen in seq-Reihenfolge an den Ledger und
   * markiert sie. Stoppt beim ersten Fehlschlag (Reihenfolge wahren) und
   * protokolliert ihn an der Zeile (attempts/last_error). Nebenlaeufige
   * Laeufe sind ueber FOR UPDATE SKIP LOCKED sicher. Liefert die Anzahl der
   * in diesem Lauf versendeten Ereignisse.
   */
  async drainOnce(limit = 100): Promise<number> {
    let sent = 0;
    await this.db.transaction(async (tx) => {
      // Relay-Gate (ADR-0021/Migration 0032): mandantenuebergreifend lesen
      // und markieren; Einfuegen bleibt mandantengebunden.
      await tx.execute(sql`select set_config('app.audit_relay', 'on', true)`);
      const pending = await tx
        .select({ id: auditOutbox.id, event: auditOutbox.event })
        .from(auditOutbox)
        .where(isNull(auditOutbox.dispatchedAt))
        .orderBy(asc(auditOutbox.seq))
        .limit(limit)
        .for('update', { skipLocked: true });
      for (const row of pending) {
        try {
          await this.send(row.event as unknown as AppendAuditEvent);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await tx
            .update(auditOutbox)
            .set({ attempts: sql`${auditOutbox.attempts} + 1`, lastError: message })
            .where(eq(auditOutbox.id, row.id));
          this.logger.warn(`Ledger-Versand gescheitert (Zeile ${row.id}): ${message}`);
          break;
        }
        await tx
          .update(auditOutbox)
          .set({
            dispatchedAt: new Date(),
            attempts: sql`${auditOutbox.attempts} + 1`,
            lastError: null,
          })
          .where(eq(auditOutbox.id, row.id));
        sent += 1;
      }
    });
    return sent;
  }

  private async send(event: AppendAuditEvent): Promise<void> {
    const response = await fetch(`${this.baseUrl}/audit/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
    });
    if (!response.ok) {
      throw new Error(`Audit-Ledger antwortete mit Status ${response.status}.`);
    }
  }
}
