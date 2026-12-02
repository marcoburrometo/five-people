import { createHash } from 'node:crypto';
import {
  type CreditBalance,
  type SuggestionCheckoutRequest,
  SuggestionCheckoutRequestSchema,
  SuggestionPurchaseIdSchema,
  type WalletPack,
  type WalletTopUpRequest,
  WalletTopUpRequestSchema,
  type WalletTopUpView,
  WalletTopUpViewSchema,
} from '@five-people/contracts';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  balanceFromStoredAccount,
  CreditLedgerError,
  type FirestoreCreditLedger,
  StoredAccountSchema,
  StoredReservationSchema,
  toStoredOperation,
} from './credits.ts';
import {
  QueueStateSchema,
  writeSuggestionQueueEntry,
} from './suggestion-queue.ts';

export const MODERATION_POLICY = 'edgy-v1';
export const CHECKOUT_LIFETIME_MS = 60 * 60 * 1000;
export const SESSION_CREATION_WINDOW_MS = 29 * 60_000;

const TopUpSchema = z
  .object({
    id: SuggestionPurchaseIdSchema,
    userId: z.string().min(1).max(128),
    packId: WalletTopUpRequestSchema.shape.packId,
    credits: z.number().int().positive().max(1_000_000_000),
    amount: z.number().int().positive().max(99_999_999),
    currency: z.string().regex(/^[a-z]{3}$/),
    createdAt: z.number().int().nonnegative(),
    status: z.enum(['pending', 'paid', 'expired', 'failed']),
    sessionId: z.string().nullable(),
    checkoutUrl: z.url().nullable(),
  })
  .strict();
export type WalletTopUp = z.infer<typeof TopUpSchema>;

const SuggestionSchema = SuggestionCheckoutRequestSchema.extend({
  id: SuggestionPurchaseIdSchema,
  userId: z.string().min(1).max(128),
  cost: z.number().int().positive().max(1_000_000_000),
  moderationPolicy: z.literal(MODERATION_POLICY),
  sequence: z.number().int().positive(),
  createdAt: z.number().int().nonnegative(),
  settled: z.boolean(),
  outcome: z.enum(['applied', 'released']).nullable(),
}).strict();
export type WalletSuggestion = z.infer<typeof SuggestionSchema>;

export class WalletConflict extends Error {
  constructor() {
    super('Wallet request conflicts or is unavailable');
  }
}

export interface VerifiedTopUpPayment {
  eventId: string;
  topUpId: string;
  sessionId: string;
  amount: number;
  currency: string;
  outcome: 'paid' | 'expired' | 'failed';
}

function ownedId(userId: string, idempotencyKey: string) {
  return createHash('sha256')
    .update(JSON.stringify([userId, idempotencyKey]))
    .digest('hex');
}

export const walletTopUpId = ownedId;
export const walletSuggestionId = ownedId;

export class FirestoreWallet {
  private readonly firestore: Firestore;
  private readonly ledger: FirestoreCreditLedger;

  constructor(firestore: Firestore, ledger: FirestoreCreditLedger) {
    this.firestore = firestore;
    this.ledger = ledger;
  }

  // Top-ups

  private topUpRef(id: string) {
    return this.firestore
      .collection('walletTopUps')
      .doc(SuggestionPurchaseIdSchema.parse(id));
  }

  private sessionRef(id: string) {
    return this.firestore.collection('walletCheckoutSessions').doc(
      z
        .string()
        .regex(/^cs_test_[A-Za-z0-9_]+$/)
        .parse(id),
    );
  }

  async findTopUp(id: string): Promise<WalletTopUp | undefined> {
    const snapshot = await this.topUpRef(id).get();
    return snapshot.exists ? TopUpSchema.parse(snapshot.data()) : undefined;
  }

  async reserveTopUp(
    userId: string,
    request: WalletTopUpRequest,
    pack: WalletPack,
    currency: string,
    now: number,
  ): Promise<WalletTopUp> {
    const command = WalletTopUpRequestSchema.parse(request);
    if (command.packId !== pack.id) throw new WalletConflict();
    const id = ownedId(userId, command.idempotencyKey);
    const ref = this.topUpRef(id);
    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists) {
        const existing = TopUpSchema.parse(snapshot.data());
        if (existing.userId !== userId || existing.packId !== pack.id)
          throw new WalletConflict();
        return existing;
      }
      const topUp = TopUpSchema.parse({
        id,
        userId,
        packId: pack.id,
        credits: pack.credits,
        amount: pack.amount,
        currency,
        createdAt: now,
        status: 'pending',
        sessionId: null,
        checkoutUrl: null,
      });
      transaction.create(ref, topUp);
      return topUp;
    });
  }

  async bindTopUpSession(id: string, sessionId: string, checkoutUrl: string) {
    const ref = this.topUpRef(id);
    const sessionRef = this.sessionRef(sessionId);
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, binding] = await Promise.all([
        transaction.get(ref),
        transaction.get(sessionRef),
      ]);
      const topUp = TopUpSchema.parse(snapshot.data());
      if (binding.exists && binding.data()?.topUpId !== id)
        throw new WalletConflict();
      if (topUp.sessionId && topUp.sessionId !== sessionId)
        throw new WalletConflict();
      const next = TopUpSchema.parse({ ...topUp, sessionId, checkoutUrl });
      transaction.set(ref, next);
      if (!binding.exists) transaction.create(sessionRef, { topUpId: id });
      return next;
    });
  }

  viewTopUp(topUp: WalletTopUp): WalletTopUpView {
    return WalletTopUpViewSchema.parse({
      id: topUp.id,
      status: topUp.status,
      credits: topUp.credits,
      amount: topUp.amount,
      currency: topUp.currency,
      checkoutUrl: topUp.status === 'pending' ? topUp.checkoutUrl : null,
    });
  }

  /** Applies a signature-verified payment outcome; credits at most once. */
  async confirmTopUp(
    payment: VerifiedTopUpPayment,
    now = new Date(),
  ): Promise<void> {
    const ref = this.topUpRef(payment.topUpId);
    const sessionRef = this.sessionRef(payment.sessionId);
    const eventRef = this.firestore.collection('walletPaymentEvents').doc(
      z
        .string()
        .regex(/^evt_[A-Za-z0-9_]+$/)
        .parse(payment.eventId),
    );
    const known = await this.findTopUp(payment.topUpId);
    if (!known) throw new WalletConflict();
    await this.ledger.getOrCreateAccount(known.userId);
    const accountRef = this.ledger.accountRef(known.userId);
    const operationKey = `topup-${known.id}`;
    const operationRef = accountRef.collection('operations').doc(operationKey);
    const ledgerRef = accountRef.collection('ledger').doc(operationKey);
    await this.firestore.runTransaction(async (transaction) => {
      const [
        topUpSnapshot,
        eventSnapshot,
        binding,
        accountSnapshot,
        operationSnapshot,
      ] = await Promise.all([
        transaction.get(ref),
        transaction.get(eventRef),
        transaction.get(sessionRef),
        transaction.get(accountRef),
        transaction.get(operationRef),
      ]);
      const topUp = TopUpSchema.parse(topUpSnapshot.data());
      if (
        (binding.exists && binding.data()?.topUpId !== payment.topUpId) ||
        (topUp.sessionId !== null && topUp.sessionId !== payment.sessionId) ||
        topUp.amount !== payment.amount ||
        topUp.currency !== payment.currency
      )
        throw new WalletConflict();
      if (eventSnapshot.exists) {
        const existing = eventSnapshot.data();
        if (
          existing?.topUpId !== payment.topUpId ||
          existing?.sessionId !== payment.sessionId ||
          existing?.outcome !== payment.outcome
        )
          throw new WalletConflict();
        return;
      }
      if (topUp.status !== 'pending' && topUp.status !== payment.outcome)
        throw new WalletConflict();
      const creditNow =
        payment.outcome === 'paid' &&
        topUp.status === 'pending' &&
        !operationSnapshot.exists;
      if (creditNow) {
        const account = StoredAccountSchema.parse(accountSnapshot.data());
        const timestamp = now.toISOString();
        const next = {
          ...account,
          availableCredits: account.availableCredits + topUp.credits,
          updatedAt: timestamp,
        };
        balanceFromStoredAccount(next);
        const operation = toStoredOperation(
          operationKey,
          'topup',
          topUp.credits,
          null,
          timestamp,
          `topup:${topUp.id}`,
        );
        transaction.update(accountRef, next);
        transaction.create(operationRef, operation);
        transaction.create(ledgerRef, {
          ...operation,
          availableDelta: topUp.credits,
          reservedDelta: 0,
        });
      }
      transaction.update(ref, {
        sessionId: payment.sessionId,
        status: payment.outcome,
      });
      if (!binding.exists)
        transaction.create(sessionRef, { topUpId: payment.topUpId });
      transaction.create(eventRef, payment);
    });
  }

  // Suggestions

  private suggestionRef(id: string) {
    return this.firestore
      .collection('walletSuggestions')
      .doc(SuggestionPurchaseIdSchema.parse(id));
  }

  private queueRef() {
    return this.firestore.collection('rootInterventionQueue').doc('state');
  }

  async findSuggestion(id: string): Promise<WalletSuggestion | undefined> {
    const snapshot = await this.suggestionRef(id).get();
    return snapshot.exists
      ? SuggestionSchema.parse(snapshot.data())
      : undefined;
  }

  /**
   * Atomically holds credits and enqueues a moderated suggestion. A retry with
   * the same key and text returns the original record without a second hold.
   */
  async submitSuggestion(
    userId: string,
    request: SuggestionCheckoutRequest,
    cost: number,
    now: number,
  ): Promise<WalletSuggestion> {
    const command = SuggestionCheckoutRequestSchema.parse(request);
    const id = ownedId(userId, command.idempotencyKey);
    await this.ledger.getOrCreateAccount(userId, new Date(now));
    const ref = this.suggestionRef(id);
    const queueRef = this.queueRef();
    const accountRef = this.ledger.accountRef(userId);
    const reservationId = `suggestion-${id}`;
    const operationKey = `suggestion-hold-${id}`;
    const reference = `suggestion:${id}`;
    const reservationRef = accountRef
      .collection('reservations')
      .doc(encodeURIComponent(reservationId));
    const operationRef = accountRef.collection('operations').doc(operationKey);
    const ledgerRef = accountRef.collection('ledger').doc(operationKey);
    const timestamp = new Date(now).toISOString();
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, queueSnapshot, accountSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(queueRef),
        transaction.get(accountRef),
      ]);
      if (snapshot.exists) {
        const existing = SuggestionSchema.parse(snapshot.data());
        if (existing.userId !== userId || existing.text !== command.text)
          throw new WalletConflict();
        return existing;
      }
      const account = StoredAccountSchema.parse(accountSnapshot.data());
      if (account.availableCredits < cost)
        throw new CreditLedgerError(
          'insufficient-credits',
          'Insufficient available credits',
        );
      const queue = queueSnapshot.exists
        ? QueueStateSchema.parse(queueSnapshot.data())
        : { lastEnqueued: 0, lastApplied: 0 };
      const entry = writeSuggestionQueueEntry(
        transaction,
        queueRef,
        queue,
        userId,
        { idempotencyKey: command.idempotencyKey, text: command.text },
        `wallet-${id}`,
      );
      const suggestion = SuggestionSchema.parse({
        ...command,
        id,
        userId,
        cost,
        moderationPolicy: MODERATION_POLICY,
        sequence: entry.sequence,
        createdAt: now,
        settled: false,
        outcome: null,
      });
      const operation = toStoredOperation(
        operationKey,
        'hold',
        cost,
        reservationId,
        timestamp,
        reference,
      );
      transaction.update(accountRef, {
        ...account,
        availableCredits: account.availableCredits - cost,
        reservedCredits: account.reservedCredits + cost,
        updatedAt: timestamp,
      });
      transaction.create(reservationRef, {
        amount: cost,
        status: 'held',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      transaction.create(operationRef, operation);
      transaction.create(ledgerRef, {
        ...operation,
        availableDelta: -cost,
        reservedDelta: cost,
      });
      transaction.create(ref, suggestion);
      return suggestion;
    });
  }

  /**
   * Captures the hold once the suggestion was applied to the story, or
   * releases it in full when the root restart discarded it. Idempotent.
   */
  async settleSuggestion(
    suggestion: WalletSuggestion,
    now = new Date(),
  ): Promise<WalletSuggestion> {
    if (suggestion.settled) return suggestion;
    const queueRef = this.queueRef();
    const discardedRef = queueRef
      .collection('discarded')
      .doc(String(suggestion.sequence).padStart(16, '0'));
    const [queue, discarded] = await this.firestore.runTransaction(
      (transaction) =>
        Promise.all([transaction.get(queueRef), transaction.get(discardedRef)]),
    );
    const outcome: 'applied' | 'released' | undefined = discarded.exists
      ? 'released'
      : queue.exists &&
          QueueStateSchema.parse(queue.data()).lastApplied >=
            suggestion.sequence
        ? 'applied'
        : undefined;
    if (!outcome) return suggestion;

    const ref = this.suggestionRef(suggestion.id);
    const accountRef = this.ledger.accountRef(suggestion.userId);
    const reservationId = `suggestion-${suggestion.id}`;
    const reservationRef = accountRef
      .collection('reservations')
      .doc(encodeURIComponent(reservationId));
    const action = outcome === 'applied' ? 'capture' : 'release';
    const operationKey = `suggestion-${action}-${suggestion.id}`;
    const operationRef = accountRef.collection('operations').doc(operationKey);
    const ledgerRef = accountRef.collection('ledger').doc(operationKey);
    const timestamp = now.toISOString();
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, accountSnapshot, reservationSnapshot] =
        await Promise.all([
          transaction.get(ref),
          transaction.get(accountRef),
          transaction.get(reservationRef),
        ]);
      const current = SuggestionSchema.parse(snapshot.data());
      if (current.settled) return current;
      const reservation = StoredReservationSchema.parse(
        reservationSnapshot.data(),
      );
      if (reservation.status !== 'held' || reservation.amount !== current.cost)
        throw new WalletConflict();
      const account = StoredAccountSchema.parse(accountSnapshot.data());
      const availableDelta = action === 'release' ? current.cost : 0;
      const operation = toStoredOperation(
        operationKey,
        action,
        current.cost,
        reservationId,
        timestamp,
        `suggestion:${current.id}`,
      );
      transaction.update(accountRef, {
        ...account,
        availableCredits: account.availableCredits + availableDelta,
        reservedCredits: account.reservedCredits - current.cost,
        updatedAt: timestamp,
      });
      transaction.update(reservationRef, {
        status: action === 'capture' ? 'captured' : 'released',
        updatedAt: timestamp,
      });
      transaction.create(operationRef, operation);
      transaction.create(ledgerRef, {
        ...operation,
        availableDelta,
        reservedDelta: -current.cost,
      });
      const next = { ...current, settled: true, outcome };
      transaction.set(ref, next);
      return next;
    });
  }

  /** Settles up to `limit` unsettled suggestions; safe to run concurrently. */
  async settlePending(limit = 25, now = new Date()): Promise<number> {
    const snapshot = await this.firestore
      .collection('walletSuggestions')
      .where('settled', '==', false)
      .limit(limit)
      .get();
    let settled = 0;
    for (const entry of snapshot.docs) {
      const result = await this.settleSuggestion(
        SuggestionSchema.parse(entry.data()),
        now,
      );
      if (result.settled) settled += 1;
    }
    return settled;
  }

  async balance(userId: string): Promise<CreditBalance> {
    return this.ledger.getOrCreateAccount(userId);
  }
}
