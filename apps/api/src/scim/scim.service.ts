import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AuditClient } from '../audit/audit.client';
import { auditDiff } from '../audit/audit-diff';
import { TenantContextService } from '../common/tenant-context.service';
import { type EmployeeRow, employees, scimTokens } from '../db/schema';
import { DB, type Database } from '../db/tokens';

/**
 * J-03: SCIM-2.0-Provisioning aus Entra ID / AD (RFC 7643/7644, minimaler
 * Umfang fuer Entra: Users anlegen, per userName korrelieren, Attribute
 * ersetzen, deaktivieren). Grundsaetze:
 * - Deprovisionierung (active=false, DELETE) setzt NUR `left_at` - nie ein
 *   Hard-Delete (Aufbewahrungspflichten, Kern-Invariante 4); die
 *   Retention-Engine uebernimmt nach Fristablauf.
 * - `employeeNumber` (Enterprise-Extension) ist Pflicht beim Anlegen: die
 *   Personalnummer ist der stabile Export-Anker.
 * - SCIM-`userName` wird als Login-Subject (`employees.external_id`)
 *   gefuehrt; das IdM muss dasselbe Subject im OIDC-Token liefern.
 * - Tokens sind mandantengebunden (`zvs1.<tenant>.<secret>`), nur als
 *   SHA-256-Hash gespeichert; der Lookup laeuft unter aktiver RLS.
 */

export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_ENTERPRISE_SCHEMA = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
export const SCIM_LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

export interface ScimUserResource {
  schemas: string[];
  id: string;
  userName: string;
  displayName: string;
  active: boolean;
  externalId?: string;
  [SCIM_ENTERPRISE_SCHEMA]: { employeeNumber: string };
  meta: { resourceType: 'User' };
}

export interface ScimListResponse {
  schemas: string[];
  totalResults: number;
  startIndex: number;
  itemsPerPage: number;
  Resources: ScimUserResource[];
}

export interface ScimCreateUserInput {
  userName: string;
  displayName?: string;
  externalId?: string;
  active?: boolean;
  employeeNumber?: string;
}

export interface ScimPatchOp {
  op: string;
  path?: string;
  value?: unknown;
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Entra sendet Booleans teils als String ('True'/'False'). */
function parseScimBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.toLowerCase() === 'true';
  throw new BadRequestException('Erwartet einen booleschen Wert fuer active.');
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

@Injectable()
export class ScimService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditClient,
  ) {}

  // ---------- Tokens (Admin-Verwaltung) ----------

  async createToken(label: string): Promise<{ id: string; token: string }> {
    const ctx = this.tenantContext.require();
    if (ctx.tenantId.includes('.')) {
      // Das Token-Format trennt Mandant und Geheimnis per Punkt.
      throw new BadRequestException('SCIM-Tokens erfordern eine tenant_id ohne Punkt.');
    }
    const secret = randomBytes(32).toString('base64url');
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .insert(scimTokens)
        .values({ tenantId: ctx.tenantId, label, tokenHash: sha256(secret) })
        .returning();
    });
    const row = rows[0];
    if (!row) throw new Error('SCIM-Token konnte nicht angelegt werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'scim.token_create',
      actorId: ctx.userId,
      subjectType: 'scim_token',
      subjectId: row.id,
      payload: { label },
    });
    // Klartext wird genau EINMAL zurueckgegeben und nie gespeichert.
    return { id: row.id, token: `zvs1.${ctx.tenantId}.${secret}` };
  }

  async listTokens(): Promise<Array<{ id: string; label: string; createdAt: Date; revokedAt: Date | null }>> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select({
          id: scimTokens.id,
          label: scimTokens.label,
          createdAt: scimTokens.createdAt,
          revokedAt: scimTokens.revokedAt,
        })
        .from(scimTokens)
        .where(eq(scimTokens.tenantId, ctx.tenantId));
    });
    return rows;
  }

  async revokeToken(id: string): Promise<void> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .update(scimTokens)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(scimTokens.tenantId, ctx.tenantId),
            eq(scimTokens.id, id),
            isNull(scimTokens.revokedAt),
          ),
        )
        .returning();
    });
    if (rows.length === 0) throw new NotFoundException('SCIM-Token nicht gefunden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'scim.token_revoke',
      actorId: ctx.userId,
      subjectType: 'scim_token',
      subjectId: id,
      payload: {},
    });
  }

  /**
   * Aufloesen eines Bearer-Tokens zum Mandanten - laeuft VOR dem
   * Tenant-Kontext des Requests; der Mandant steht im Token selbst, damit
   * der Hash-Lookup unter aktiver RLS stattfindet (Kern-Invariante 3).
   */
  async verifyToken(token: string): Promise<{ tenantId: string } | null> {
    const [version, tenantId, ...secretParts] = token.split('.');
    const secret = secretParts.join('.');
    if (version !== 'zvs1' || !tenantId || secret.length === 0) return null;
    const hash = sha256(secret);
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      return tx
        .select({ id: scimTokens.id })
        .from(scimTokens)
        .where(
          and(
            eq(scimTokens.tenantId, tenantId),
            eq(scimTokens.tokenHash, hash),
            isNull(scimTokens.revokedAt),
          ),
        );
    });
    return rows.length > 0 ? { tenantId } : null;
  }

  // ---------- Users ----------

  async createUser(input: ScimCreateUserInput): Promise<ScimUserResource> {
    const ctx = this.tenantContext.require();
    if (!input.employeeNumber) {
      throw new BadRequestException(
        'employeeNumber (Enterprise-Extension) ist Pflicht: die Personalnummer ist der stabile Export-Anker.',
      );
    }
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .insert(employees)
        .values({
          tenantId: ctx.tenantId,
          personnelNumber: input.employeeNumber!,
          displayName: input.displayName ?? input.userName,
          externalId: input.userName,
          scimExternalId: input.externalId ?? null,
          leftAt: input.active === false ? todayIso() : null,
        })
        .returning();
    });
    const row = rows[0];
    if (!row) throw new Error('Mitarbeitender konnte nicht angelegt werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'employee.create',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: row.id,
      payload: { personnelNumber: row.personnelNumber, source: 'scim' },
    });
    return toResource(row);
  }

  async getUser(id: string): Promise<ScimUserResource> {
    const row = await this.findEmployee(id);
    return toResource(row);
  }

  async listUsers(filter?: string, startIndex = 1, count = 100): Promise<ScimListResponse> {
    const ctx = this.tenantContext.require();
    let userName: string | undefined;
    if (filter !== undefined) {
      // Entra korreliert ausschliesslich ueber `userName eq "..."`.
      const match = /^userName eq "([^"]+)"$/i.exec(filter.trim());
      if (!match) throw new BadRequestException('Unterstuetzt wird nur: userName eq "..."');
      userName = match[1];
    }
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(employees)
        .where(
          and(
            eq(employees.tenantId, ctx.tenantId),
            ...(userName !== undefined ? [eq(employees.externalId, userName)] : []),
          ),
        );
    });
    const page = rows.slice(startIndex - 1, startIndex - 1 + count);
    return {
      schemas: [SCIM_LIST_SCHEMA],
      totalResults: rows.length,
      startIndex,
      itemsPerPage: page.length,
      Resources: page.map(toResource),
    };
  }

  async patchUser(id: string, operations: ScimPatchOp[]): Promise<ScimUserResource> {
    const current = await this.findEmployee(id);
    const next: Partial<Pick<EmployeeRow, 'displayName' | 'externalId' | 'personnelNumber' | 'leftAt'>> = {};
    for (const op of operations) {
      if (op.op.toLowerCase() !== 'replace' && op.op.toLowerCase() !== 'add') {
        throw new BadRequestException(`Nicht unterstuetzte SCIM-Operation: ${op.op}`);
      }
      // Entra sendet teils path-lose Ops mit einem Objekt als value.
      const entries: Array<[string, unknown]> =
        op.path !== undefined
          ? [[op.path, op.value]]
          : Object.entries((op.value ?? {}) as Record<string, unknown>);
      for (const [path, value] of entries) {
        switch (path) {
          case 'active':
            next.leftAt = parseScimBoolean(value) ? null : (current.leftAt ?? todayIso());
            break;
          case 'displayName':
            next.displayName = String(value);
            break;
          case 'userName':
            next.externalId = String(value);
            break;
          case `${SCIM_ENTERPRISE_SCHEMA}:employeeNumber`:
          case 'employeeNumber':
            next.personnelNumber = String(value);
            break;
          default:
            // Unbekannte Attribute werden ignoriert (RFC 7644: keine Pflicht,
            // jedes Attribut zu persistieren) - nichts wird still verworfen,
            // was lohnrelevant waere.
            break;
        }
      }
    }
    return this.applyUpdate(current, next);
  }

  /** DELETE deaktiviert nur (left_at); der Datensatz bleibt (GoBD/Retention). */
  async deleteUser(id: string): Promise<void> {
    const current = await this.findEmployee(id);
    await this.applyUpdate(current, { leftAt: current.leftAt ?? todayIso() });
  }

  private async findEmployee(id: string): Promise<EmployeeRow> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(employees)
        .where(and(eq(employees.tenantId, ctx.tenantId), eq(employees.id, id)));
    });
    if (!rows[0]) throw new NotFoundException('SCIM-User nicht gefunden.');
    return rows[0];
  }

  private async applyUpdate(
    current: EmployeeRow,
    next: Partial<Pick<EmployeeRow, 'displayName' | 'externalId' | 'personnelNumber' | 'leftAt'>>,
  ): Promise<ScimUserResource> {
    const ctx = this.tenantContext.require();
    const changed = auditDiff(
      current as unknown as Record<string, unknown>,
      next as Record<string, unknown>,
      ['displayName', 'externalId', 'personnelNumber', 'leftAt'],
    );
    if (Object.keys(changed).length === 0) return toResource(current);
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .update(employees)
        .set(Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.new])))
        .where(and(eq(employees.tenantId, ctx.tenantId), eq(employees.id, current.id)))
        .returning();
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'employee.update',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: current.id,
      payload: { changed, source: 'scim' },
    });
    return toResource(rows[0]!);
  }
}

function toResource(row: EmployeeRow): ScimUserResource {
  return {
    schemas: [SCIM_USER_SCHEMA, SCIM_ENTERPRISE_SCHEMA],
    id: row.id,
    userName: row.externalId ?? row.personnelNumber,
    displayName: row.displayName,
    active: row.leftAt === null,
    ...(row.scimExternalId !== null ? { externalId: row.scimExternalId } : {}),
    [SCIM_ENTERPRISE_SCHEMA]: { employeeNumber: row.personnelNumber },
    meta: { resourceType: 'User' },
  };
}
