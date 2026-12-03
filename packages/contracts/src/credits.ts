import { z } from 'zod';

export const CreditIdentifierSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

const CreditAmountSchema = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);

export const CreditBalanceSchema = z
  .object({
    availableCredits: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER),
    reservedCredits: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER),
    creditDeficit: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .optional(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const CreditHoldRequestSchema = z
  .object({
    idempotencyKey: CreditIdentifierSchema,
    reservationId: CreditIdentifierSchema,
    amount: CreditAmountSchema,
  })
  .strict();

export const CreditFinalizeRequestSchema = z
  .object({
    idempotencyKey: CreditIdentifierSchema,
  })
  .strict();

export const CreditReservationIdSchema = CreditIdentifierSchema;

export const CreditOperationResultSchema = z
  .object({
    balance: CreditBalanceSchema,
    duplicate: z.boolean(),
  })
  .strict();

export type CreditBalance = z.infer<typeof CreditBalanceSchema>;
export type CreditHoldRequest = z.infer<typeof CreditHoldRequestSchema>;
export type CreditFinalizeRequest = z.infer<typeof CreditFinalizeRequestSchema>;
export type CreditOperationResult = z.infer<typeof CreditOperationResultSchema>;
