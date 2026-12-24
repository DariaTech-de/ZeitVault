import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AccountBalance, StatementLine } from '@zeitvault/domain';
import { accountKindSchema, postAccountTransactionSchema } from '@zeitvault/types';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TenantGuard } from '../common/tenant.guard';
import type { AccountTransactionRow } from '../db/schema';
import { AccountsService } from './accounts.service';

@ApiTags('Arbeitszeitkonten')
@ApiBearerAuth()
@UseGuards(TenantGuard, RolesGuard)
@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  /** Kontobuchung anlegen (nur Vorgesetzte/Administration). */
  @Post('transactions')
  @Roles('manager', 'admin')
  async post(@Body() body: unknown): Promise<AccountTransactionRow> {
    const input = postAccountTransactionSchema.parse(body);
    return this.accounts.post(input);
  }

  /** D-01: Kappungslauf Gleitzeit je Periode (nur Administration). */
  @Post('flextime/cap')
  @Roles('admin')
  async capFlextime(@Body() body: unknown): Promise<AccountTransactionRow[]> {
    const input = z
      .object({
        period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        employeeId: z.string().uuid().optional(),
      })
      .parse(body);
    return this.accounts.applyFlextimeCap(input.period, input.employeeId);
  }

  /** D-02 (ADR-0023): monatliche Fortschreibung des Jahreskontos (Ist - Soll). */
  @Post('annual/accrual')
  @Roles('admin')
  async annualAccrual(@Body() body: unknown): Promise<AccountTransactionRow[]> {
    const input = z
      .object({
        period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        employeeId: z.string().uuid().optional(),
      })
      .parse(body);
    return this.accounts.applyAnnualAccrual(input.period, input.employeeId);
  }

  /** D-02: Kappungslauf des Jahreskontos am Ende des Ausgleichszeitraums. */
  @Post('annual/cap')
  @Roles('admin')
  async annualCap(@Body() body: unknown): Promise<AccountTransactionRow[]> {
    const input = z
      .object({
        startYear: z.number().int().min(2000).max(2200),
        employeeId: z.string().uuid().optional(),
      })
      .parse(body);
    return this.accounts.applyAnnualCap(input.startYear, input.employeeId);
  }

  /** D-02: Ampelstatus des Jahreskontos (Self-Service, ADR-0023). */
  @Get('annual-status')
  async annualStatus(
    @Query('employeeId') employeeId: string,
  ): Promise<Awaited<ReturnType<AccountsService['annualStatus']>>> {
    return this.accounts.annualStatus(z.string().uuid().parse(employeeId));
  }

  /** Salden aller Konten eines Mitarbeitenden. */
  @Get('balances')
  async balances(@Query('employeeId') employeeId: string): Promise<AccountBalance[]> {
    return this.accounts.balances(employeeId);
  }

  /** Kontoauszug (laufender Saldo), optional ?account=overtime|flextime|vacation. */
  @Get('statement')
  async statement(
    @Query('employeeId') employeeId: string,
    @Query('account') account?: string,
  ): Promise<StatementLine[]> {
    const parsed = account ? accountKindSchema.parse(account) : undefined;
    return this.accounts.statement(employeeId, parsed);
  }
}
