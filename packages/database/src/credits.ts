import {
  type CreditBalance,
  CreditBalanceSchema,
  type CreditFinalizeRequest,
  CreditFinalizeRequestSchema,
  type CreditHoldRequest,
  CreditHoldRequestSchema,
  type CreditOperationResult,
  CreditOperationResultSchema,
  type WalletTransaction,
  WalletTransactionSchema,
} from '@five-people/contracts';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';

export const INITIAL_SPECTATOR_CREDITS = 2;

export const StoredAccountSchema = z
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
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const StoredReservationSchema = z
  .object({
    amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    status: z.enum(['held', 'released', 'captured']),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const StoredOperationSchema = z
  .object({
    idempotencyKey: z.string(),
    action: z.enum([
      'grant',
      'topup',
      'hold',
      'release',
      'capture',
      'adjustment',
    ]),
    amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    reservationId: z.string().nullable(),
    reference: z.string().min(1).max(256).optional(),
    createdAt: z.string().datetime(),
  })
  .strict();

const StoredLedgerEntrySchema = StoredOperationSchema.extend({
  availableDelta: z.number().int(),
  reservedDelta: z.number().int(),
}).strict();

function transactionKind(
  entry: z.infer<typeof StoredLedgerEntrySchema>,
): WalletTransaction['kind'] {
  if (entry.action === 'grant' || entry.action === 'topup') return entry.action;
  if (entry.action === 'adjustment') return 'payment-adjustment';
  if (entry.reference?.startsWith('suggestion:')) {
    return `suggestion-${entry.action}` as WalletTransaction['kind'];
  }
  return 'other';
}

export type CreditLedgerErrorCode =
  | 'insufficient-credits'
  | 'reservation-exists'
  | 'reservation-not-found'
  | 'reservation-not-active'
  | 'idempotency-conflict';

export class CreditLedgerError extends Error {
  readonly code: CreditLedgerErrorCode;

  constructor(code: CreditLedgerErrorCode, message: string) {
    super(message);
    this.name = 'CreditLedgerError';
    this.code = code;
  }
}

export function documentId(value: string, label: string): string {
  if (!value) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return encodeURIComponent(value);
}

export function balanceFromStoredAccount(value: unknown): CreditBalance {
  const account = StoredAccountSchema.parse(value);
  return CreditBalanceSchema.parse({
    availableCredits: account.availableCredits,
    reservedCredits: account.reservedCredits,
    ...(account.creditDeficit !== undefined
      ? { creditDeficit: account.creditDeficit }
      : {}),
    updatedAt: account.updatedAt,
  });
}

export function toStoredOperation(
  idempotencyKey: string,
  action: z.infer<typeof StoredOperationSchema>['action'],
  amount: number,
  reservationId: string | null,
  createdAt: string,
  reference?: string,
) {
  return StoredOperationSchema.parse({
    idempotencyKey,
    action,
    amount,
    reservationId,
    ...(reference === undefined ? {} : { reference }),
    createdAt,
  });
}

export class FirestoreCreditLedger {
  private readonly firestore: Firestore;
  private readonly initialGrant: number;
  private readonly initialGrantEligible:
    | ((userId: string) => Promise<boolean>)
    | undefined;
  readonly mode: 'test' | 'live';

  constructor(
    firestore: Firestore,
    options: {
      initialGrant?: number;
      initialGrantEligible?: (userId: string) => Promise<boolean>;
      mode?: 'test' | 'live';
    } = {},
  ) {
    const initialGrant = options.initialGrant ?? 0;
    if (!Number.isSafeInteger(initialGrant) || initialGrant < 0) {
      throw new TypeError('Initial grant must be a nonnegative integer');
    }
    this.firestore = firestore;
    this.initialGrant = initialGrant;
    this.mode = options.mode ?? 'test';
    if (
      this.mode === 'live' &&
      initialGrant !== 0 &&
      initialGrant !== INITIAL_SPECTATOR_CREDITS
    )
      throw new Error('Invalid initial grant for live credit accounts');
    if (initialGrant > 0 && !options.initialGrantEligible)
      throw new Error('Initial grant eligibility check is required');
    this.initialGrantEligible = options.initialGrantEligible;
  }

  async history(userId: string, limit = 50): Promise<WalletTransaction[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError('History limit must be between 1 and 100');
    }
    const snapshot = await this.accountRef(userId)
      .collection('ledger')
      .orderBy('createdAt', 'desc')
      .limit(limit)
      .get();
    return snapshot.docs.map((entry) => {
      const stored = StoredLedgerEntrySchema.parse(entry.data());
      return WalletTransactionSchema.parse({
        id: entry.id,
        kind: transactionKind(stored),
        amount: stored.amount,
        availableDelta: stored.availableDelta,
        reservedDelta: stored.reservedDelta,
        createdAt: stored.createdAt,
      });
    });
  }

  async getOrCreateAccount(
    userId: string,
    now = new Date(),
  ): Promise<CreditBalance> {
    const accountRef = this.accountRef(userId);
    const operationRef = accountRef
      .collection('operations')
      .doc('initial-grant');
    const ledgerRef = accountRef.collection('ledger').doc('initial-grant');
    const timestamp = now.toISOString();

    let grant = 0;
    if (this.initialGrant > 0 && this.initialGrantEligible) {
      const existing = await accountRef.get();
      if (existing.exists) return balanceFromStoredAccount(existing.data());
      if (await this.initialGrantEligible(userId)) grant = this.initialGrant;
    }

    return this.firestore.runTransaction(async (transaction) => {
      const [accountSnapshot, operationSnapshot, ledgerSnapshot] =
        await Promise.all([
          transaction.get(accountRef),
          transaction.get(operationRef),
          transaction.get(ledgerRef),
        ]);
      if (accountSnapshot.exists) {
        return balanceFromStoredAccount(accountSnapshot.data());
      }
      if (operationSnapshot.exists || ledgerSnapshot.exists) {
        throw new Error('Credit account grant exists without its account');
      }

      const account = {
        availableCredits: grant,
        reservedCredits: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      transaction.create(accountRef, account);
      if (grant > 0) {
        const grantOperation = toStoredOperation(
          'initial-grant',
          'grant',
          grant,
          null,
          timestamp,
        );
        transaction.create(operationRef, grantOperation);
        transaction.create(ledgerRef, {
          ...grantOperation,
          availableDelta: grant,
          reservedDelta: 0,
        });
      }
      return balanceFromStoredAccount(account);
    });
  }

  async hold(
    userId: string,
    request: CreditHoldRequest,
    now = new Date(),
  ): Promise<CreditOperationResult> {
    const command = CreditHoldRequestSchema.parse(request);
    return this.mutate(
      userId,
      command.idempotencyKey,
      'hold',
      command.reservationId,
      command.amount,
      now,
    );
  }

  async release(
    userId: string,
    reservationId: string,
    request: CreditFinalizeRequest,
    now = new Date(),
  ): Promise<CreditOperationResult> {
    const command = CreditFinalizeRequestSchema.parse(request);
    return this.mutate(
      userId,
      command.idempotencyKey,
      'release',
      reservationId,
      undefined,
      now,
    );
  }

  async capture(
    userId: string,
    reservationId: string,
    request: CreditFinalizeRequest,
    now = new Date(),
  ): Promise<CreditOperationResult> {
    const command = CreditFinalizeRequestSchema.parse(request);
    return this.mutate(
      userId,
      command.idempotencyKey,
      'capture',
      reservationId,
      undefined,
      now,
    );
  }

  private async mutate(
    userId: string,
    idempotencyKey: string,
    action: 'hold' | 'release' | 'capture',
    reservationId: string,
    requestedAmount: number | undefined,
    now: Date,
  ): Promise<CreditOperationResult> {
    if (this.mode === 'live')
      throw new Error('Live wallet mutations require the wallet service');
    const accountRef = this.accountRef(userId);
    const operationRef = accountRef
      .collection('operations')
      .doc(documentId(idempotencyKey, 'Idempotency key'));
    const ledgerRef = accountRef
      .collection('ledger')
      .doc(documentId(idempotencyKey, 'Idempotency key'));
    const reservationRef = accountRef
      .collection('reservations')
      .doc(documentId(reservationId, 'Reservation ID'));
    const timestamp = now.toISOString();

    return this.firestore.runTransaction(async (transaction) => {
      const [accountSnapshot, operationSnapshot, reservationSnapshot] =
        await Promise.all([
          transaction.get(accountRef),
          transaction.get(operationRef),
          transaction.get(reservationRef),
        ]);
      if (!accountSnapshot.exists) {
        throw new Error('Credit account must be initialized before mutation');
      }
      const storedAccount = StoredAccountSchema.parse(accountSnapshot.data());

      if (operationSnapshot.exists) {
        const operation = StoredOperationSchema.parse(operationSnapshot.data());
        const matches =
          operation.idempotencyKey === idempotencyKey &&
          operation.action === action &&
          operation.reservationId === reservationId &&
          (requestedAmount === undefined ||
            operation.amount === requestedAmount);
        if (!matches) {
          throw new CreditLedgerError(
            'idempotency-conflict',
            'Idempotency key was already used for a different operation',
          );
        }
        return CreditOperationResultSchema.parse({
          balance: balanceFromStoredAccount(storedAccount),
          duplicate: true,
        });
      }

      let amount = requestedAmount;
      let availableDelta = 0;
      let reservedDelta = 0;
      let reservationStatus: 'held' | 'released' | 'captured' = 'held';
      if (action === 'hold') {
        if (reservationSnapshot.exists) {
          throw new CreditLedgerError(
            'reservation-exists',
            'Reservation ID is already in use',
          );
        }
        if (amount === undefined) {
          throw new TypeError('A hold amount is required');
        }
        if (storedAccount.availableCredits < amount) {
          throw new CreditLedgerError(
            'insufficient-credits',
            'Insufficient available credits',
          );
        }
        availableDelta = -amount;
        reservedDelta = amount;
      } else {
        if (!reservationSnapshot.exists) {
          throw new CreditLedgerError(
            'reservation-not-found',
            'Reservation does not exist',
          );
        }
        const reservation = StoredReservationSchema.parse(
          reservationSnapshot.data(),
        );
        if (reservation.status !== 'held') {
          throw new CreditLedgerError(
            'reservation-not-active',
            'Reservation has already been finalized',
          );
        }
        amount = reservation.amount;
        reservedDelta = -amount;
        reservationStatus = action === 'release' ? 'released' : 'captured';
        if (action === 'release') availableDelta = amount;
      }
      const operationAmount = amount;
      if (operationAmount === undefined) {
        throw new TypeError('Credit operation amount is required');
      }

      const nextAccount = {
        ...storedAccount,
        availableCredits: storedAccount.availableCredits + availableDelta,
        reservedCredits: storedAccount.reservedCredits + reservedDelta,
        updatedAt: timestamp,
      };
      const balance = balanceFromStoredAccount(nextAccount);
      const operation = toStoredOperation(
        idempotencyKey,
        action,
        operationAmount,
        reservationId,
        timestamp,
      );
      transaction.update(accountRef, nextAccount);
      if (action === 'hold') {
        transaction.create(reservationRef, {
          amount: operationAmount,
          status: 'held',
          createdAt: timestamp,
          updatedAt: timestamp,
        });
      } else {
        transaction.update(reservationRef, {
          status: reservationStatus,
          updatedAt: timestamp,
        });
      }
      transaction.create(operationRef, operation);
      transaction.create(ledgerRef, {
        ...operation,
        availableDelta,
        reservedDelta,
      });
      return CreditOperationResultSchema.parse({ balance, duplicate: false });
    });
  }

  accountRef(userId: string) {
    return this.firestore
      .collection(this.mode === 'live' ? 'liveWalletAccounts' : 'accounts')
      .doc(documentId(userId, 'User ID'));
  }
}
