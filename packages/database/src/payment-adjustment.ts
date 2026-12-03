import { z } from 'zod';

export const FinancialPositionSchema = z
  .object({
    refunded: z.number().int().nonnegative().max(99_999_999),
    lost: z.number().int().nonnegative().max(99_999_999),
  })
  .strict();
export type FinancialPosition = z.infer<typeof FinancialPositionSchema>;

export function reversedCredits(
  credits: number,
  amount: number,
  position: FinancialPosition,
) {
  const { refunded, lost } = FinancialPositionSchema.parse(position);
  if (
    !Number.isSafeInteger(credits) ||
    credits <= 0 ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  )
    throw new Error('Invalid original purchase');
  // Never reverse more than the original credits, even for overlapping losses.
  const loss = BigInt(Math.min(amount, refunded + lost));
  return Number(
    (BigInt(credits) * loss + BigInt(amount) - 1n) / BigInt(amount),
  );
}
