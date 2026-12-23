import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { CreateEmployee } from '@zeitvault/types';
import { AuditClient } from '../audit/audit.client';
import { auditDiff } from '../audit/audit-diff';
import { TenantContextService } from '../common/tenant-context.service';
import { type EmployeeRow, employeePhotos, employees,
  orgUnits,
  type OrgUnitRow,
} from '../db/schema';
import { DB, type Database } from '../db/tokens';
import { LicensingService } from '../licensing/licensing.service';

export interface EmployeeSummary {
  id: string;
  personnelNumber: string;
  displayName: string;
  hasPhoto: boolean;
}

@Injectable()
export class AdminService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly tenantContext: TenantContextService,
    private readonly licensing: LicensingService,
    private readonly audit: AuditClient,
  ) {}

  /** Mitarbeitende des Mandanten (RLS-mandantenscharf), inkl. Foto-Flag. */
  async listEmployees(): Promise<EmployeeSummary[]> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const rows = await tx
        .select({
          id: employees.id,
          personnelNumber: employees.personnelNumber,
          displayName: employees.displayName,
          photoId: employeePhotos.employeeId,
        })
        .from(employees)
        .leftJoin(employeePhotos, eq(employeePhotos.employeeId, employees.id))
        .where(eq(employees.tenantId, ctx.tenantId))
        .orderBy(asc(employees.personnelNumber));
      return rows.map((r) => ({
        id: r.id,
        personnelNumber: r.personnelNumber,
        displayName: r.displayName,
        hasPhoto: r.photoId !== null,
      }));
    });
  }

  private tx<T>(fn: (tx: Parameters<Parameters<Database['transaction']>[0]>[0], tenantId: string) => Promise<T>): Promise<T> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return fn(tx, ctx.tenantId);
    });
  }

  private async requireEmployee(tx: Parameters<Parameters<Database['transaction']>[0]>[0], tenantId: string, employeeId: string): Promise<void> {
    const rows = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.tenantId, tenantId), eq(employees.id, employeeId)));
    if (!rows[0]) throw new NotFoundException('Mitarbeitender nicht gefunden.');
  }

  /** Setzt/ersetzt das Anzeigefoto eines Mitarbeitenden (RLS, Audit). */
  async setPhoto(employeeId: string, contentType: string, data: Buffer): Promise<void> {
    const ctx = this.tenantContext.require();
    await this.tx(async (tx, tenantId) => {
      await this.requireEmployee(tx, tenantId, employeeId);
      await tx
        .insert(employeePhotos)
        .values({ employeeId, tenantId, contentType, data, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: employeePhotos.employeeId,
          set: { contentType, data, updatedAt: new Date() },
        });
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'employee.photo.set',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: employeeId,
      payload: { contentType, bytes: data.length },
    });
  }

  /** Anzeigefoto eines Mitarbeitenden (RLS-mandantenscharf). */
  async getPhoto(employeeId: string): Promise<{ contentType: string; data: Buffer } | null> {
    return this.tx(async (tx, tenantId) => {
      const rows = await tx
        .select({ contentType: employeePhotos.contentType, data: employeePhotos.data })
        .from(employeePhotos)
        .where(and(eq(employeePhotos.tenantId, tenantId), eq(employeePhotos.employeeId, employeeId)));
      const row = rows[0];
      return row ? { contentType: row.contentType, data: row.data } : null;
    });
  }

  /** Entfernt das Anzeigefoto eines Mitarbeitenden (RLS, Audit). */
  async deletePhoto(employeeId: string): Promise<void> {
    const ctx = this.tenantContext.require();
    await this.tx(async (tx, tenantId) => {
      await tx
        .delete(employeePhotos)
        .where(and(eq(employeePhotos.tenantId, tenantId), eq(employeePhotos.employeeId, employeeId)));
    });
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'employee.photo.delete',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: employeeId,
      payload: {},
    });
  }

  /**
   * Legt einen Mitarbeitenden an. Die Aktivierung belegt einen Lizenz-Sitzplatz;
   * ist das Kontingent erschöpft, wird mit 409 abgelehnt (ADR-0013). Erzeugt ein
   * unveränderliches AuditEvent (employee.create, Kern-Invariante 2).
   */
  async createEmployee(input: CreateEmployee): Promise<EmployeeRow> {
    const ctx = this.tenantContext.require();
    // Sitzplatz-Durchsetzung VOR dem Insert.
    await this.licensing.assertSeatAvailable();

    const row = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const existing = await tx
        .select({ id: employees.id })
        .from(employees)
        .where(eq(employees.personnelNumber, input.personnelNumber));
      if (existing.length > 0) {
        throw new ConflictException(`Personalnummer ${input.personnelNumber} ist bereits vergeben.`);
      }
      const inserted = await tx
        .insert(employees)
        .values({
          tenantId: ctx.tenantId,
          personnelNumber: input.personnelNumber,
          displayName: input.displayName,
          externalId: input.externalId ?? null,
          birthDate: input.birthDate ?? null,
          hourlyBaseWageCents: input.hourlyBaseWageCents ?? null,
          hiredAt: input.hiredAt ?? null,
          leftAt: input.leftAt ?? null,
          status: 'active',
        })
        .returning();
      return inserted[0];
    });
    if (!row) throw new Error('Mitarbeitender konnte nicht angelegt werden.');

    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'employee.create',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: row.id,
      payload: { personnelNumber: row.personnelNumber },
    });
    return row;
  }

  /**
   * G-01: Aenderung lohnrelevanter Stammdaten - auditiert mit ALT->NEU-Diff
   * (employee.update). Ohne tatsaechliche Wertaenderung entsteht KEIN Event.
   * Die Personalnummer ist bewusst nicht aenderbar (stabiler Export-Anker).
   */
  async updateEmployee(
    employeeId: string,
    input: {
      displayName?: string;
      hourlyBaseWageCents?: number | null;
      nightWorker?: boolean;
      birthDate?: string | null;
      hiredAt?: string | null;
      leftAt?: string | null;
      workTimeModelId?: string | null;
      costCenter?: string | null;
    },
  ): Promise<EmployeeRow> {
    const ctx = this.tenantContext.require();
    const { row, changed } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      const current = (
        await tx
          .select()
          .from(employees)
          .where(and(eq(employees.tenantId, ctx.tenantId), eq(employees.id, employeeId)))
      )[0];
      if (!current) throw new NotFoundException('Mitarbeitender nicht gefunden.');
      const changed = auditDiff(
        current as unknown as Record<string, unknown>,
        input as Record<string, unknown>,
        ['displayName', 'hourlyBaseWageCents', 'nightWorker', 'birthDate', 'hiredAt', 'leftAt', 'workTimeModelId', 'costCenter'],
      );
      if (Object.keys(changed).length === 0) return { row: current, changed };
      const updated = await tx
        .update(employees)
        .set(Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.new])))
        .where(and(eq(employees.tenantId, ctx.tenantId), eq(employees.id, employeeId)))
        .returning();
      return { row: updated[0]!, changed };
    });
    if (Object.keys(changed).length > 0) {
      await this.audit.append({
        tenantId: ctx.tenantId,
        action: 'employee.update',
        actorId: ctx.userId,
        subjectType: 'employee',
        subjectId: employeeId,
        payload: { changed },
      });
    }
    return row;
  }

  /** I-02: Organisationseinheit anlegen (Report-Filter). */
  async createOrgUnit(input: { name: string }): Promise<OrgUnitRow> {
    const ctx = this.tenantContext.require();
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .insert(orgUnits)
        .values({ tenantId: ctx.tenantId, name: input.name })
        .returning();
    });
    const row = rows[0];
    if (!row) throw new Error('Organisationseinheit konnte nicht angelegt werden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'org_unit.create',
      actorId: ctx.userId,
      subjectType: 'org_unit',
      subjectId: row.id,
      payload: { name: input.name },
    });
    return row;
  }

  async listOrgUnits(): Promise<OrgUnitRow[]> {
    const ctx = this.tenantContext.require();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .select()
        .from(orgUnits)
        .where(eq(orgUnits.tenantId, ctx.tenantId))
        .orderBy(asc(orgUnits.name));
    });
  }

  /** I-02: Mitarbeitenden einer Organisationseinheit zuordnen (null = keine). */
  async assignOrgUnit(employeeId: string, orgUnitId: string | null): Promise<void> {
    const ctx = this.tenantContext.require();
    const updated = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
      return tx
        .update(employees)
        .set({ orgUnitId })
        .where(and(eq(employees.tenantId, ctx.tenantId), eq(employees.id, employeeId)))
        .returning();
    });
    if (!updated[0]) throw new NotFoundException('Mitarbeitender nicht gefunden.');
    await this.audit.append({
      tenantId: ctx.tenantId,
      action: 'employee.org_unit_assign',
      actorId: ctx.userId,
      subjectType: 'employee',
      subjectId: employeeId,
      payload: { orgUnitId: orgUnitId ?? 'none' },
    });
  }
}
