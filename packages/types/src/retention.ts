import { z } from 'zod';

export const retentionClassSchema = z.enum(['gobd_10y', 'payroll_6y', 'milog_2y', 'dsgvo_general']);

/** G-03: Datenarten; die laengste zutreffende Frist bestimmt das Loeschdatum. */
export const dataCategorySchema = z.enum([
  'working_time_records',
  'payroll_records',
  'accounting_documents',
  'employee_master_data',
]);
export type DataCategoryInput = z.infer<typeof dataCategorySchema>;
export type RetentionClassInput = z.infer<typeof retentionClassSchema>;

/**
 * Sperrung eines Mitarbeitenden (Austritt/Löschanfrage). Setzt den
 * Aufbewahrungsrahmen; die harte Löschung erfolgt erst nach Fristablauf
 * (Kern-Invariante 4).
 */
export const blockEmployeeSchema = z.object({
  retentionClass: retentionClassSchema.default('gobd_10y'),
  /** G-03: alternativ die betroffenen Datenarten - die laengste Frist gewinnt. */
  dataCategories: z.array(dataCategorySchema).min(1).optional(),
  reason: z.string().max(500).optional(),
});
export type BlockEmployeeInput = z.infer<typeof blockEmployeeSchema>;
