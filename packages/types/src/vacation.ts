import { z } from 'zod';
import { uuidSchema } from './common';

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Erwartet YYYY-MM-DD');

/**
 * Urlaubsprofil (E-01/E-02): Wochenverteilung mit Gueltigkeit und
 * vertraglicher Urlaubsbasis in WERKTAGEN (Mo-Sa, >= 24 nach Paragraf 3
 * BUrlG).
 */
export const setVacationProfileSchema = z
  .object({
    employeeId: uuidSchema,
    validFrom: isoDateSchema,
    validTo: isoDateSchema.optional(),
    workdaysPerWeek: z.number().int().min(1).max(6),
    baseWerktage: z.number().int().min(24).max(60).optional(),
  })
  .refine((v) => v.validTo === undefined || v.validFrom <= v.validTo, {
    message: 'validFrom muss <= validTo sein',
    path: ['validTo'],
  });
export type SetVacationProfile = z.infer<typeof setVacationProfileSchema>;

/** E-03: Uebertragsstichtag 'MM-DD' (Paragraf 7 Abs. 3 BUrlG, Default 31.03.). */
export const vacationSettingsSchema = z.object({
  carryoverDeadline: z
    .string()
    .regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/, "Erwartet 'MM-DD'"),
});
export type VacationSettingsInput = z.infer<typeof vacationSettingsSchema>;
