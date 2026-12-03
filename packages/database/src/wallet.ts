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
  type FinancialPosition,
  reversedCredits,
} from './payment-adjustment.ts';
import {
  QueuedInterventionSchema,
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
    revokedCredits: z.number().int().nonnegative().optional(),
    reconciliationOwner: z.string().nullable().optional(),
    reconciliationUntil: z.number().int().nonnegative().optional(),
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
  mode?: 'test' | 'live';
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

  private collection(name: string) {
    return this.firestore.collection(
      this.ledger.mode === 'live'
        ? `live${name[0]?.toUpperCase()}${name.slice(1)}`
        : name,
    );
  }

  // Top-ups

  private topUpRef(id: string) {
    return this.collection('walletTopUps').doc(
      SuggestionPurchaseIdSchema.parse(id),
    );
  }

  private sessionRef(id: string) {
    return this.collection('walletCheckoutSessions').doc(
      z
        .string()
        .regex(
          this.ledger.mode === 'live'
            ? /^cs_live_[A-Za-z0-9_]+$/
            : /^cs_test_[A-Za-z0-9_]+$/,
        )
        .parse(id),
    );
  }

  async findTopUp(id: string): Promise<WalletTopUp | undefined> {
    const snapshot = await this.topUpRef(id).get();
    return snapshot.exists ? TopUpSchema.parse(snapshot.data()) : undefined;
  }

  async reconciliationBatch() {
    const ref = this.collection('walletMaintenance').doc('reconciliation');
    const state = await ref.get();
    const cursor = z.string().optional().parse(state.data()?.cursor);
    let query = this.collection('walletTopUps').orderBy('__name__').limit(10);
    if (cursor) query = query.startAfter(cursor);
    const batch = await query.get();
    return batch.docs.map((entry) => TopUpSchema.parse(entry.data()));
  }

  async advanceReconciliation(cursor?: string) {
    await this.collection('walletMaintenance')
      .doc('reconciliation')
      .set(cursor ? { cursor: SuggestionPurchaseIdSchema.parse(cursor) } : {});
  }

  async expireUnboundTopUp(id: string, now: number) {
    if (this.ledger.mode !== 'live')
      throw new Error('Checkout recovery requires live wallet isolation');
    const ref = this.topUpRef(id);
    await this.firestore.runTransaction(async (tx) => {
      const topUp = TopUpSchema.parse((await tx.get(ref)).data());
      if (
        topUp.status === 'pending' &&
        topUp.sessionId === null &&
        now >= topUp.createdAt + CHECKOUT_LIFETIME_MS
      )
        tx.update(ref, { status: 'expired' });
    });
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

  /** Applies a verified webhook or server-retrieved outcome at most once. */
  async confirmTopUp(
    payment: VerifiedTopUpPayment,
    now = new Date(),
  ): Promise<void> {
    const ref = this.topUpRef(payment.topUpId);
    const sessionRef = this.sessionRef(payment.sessionId);
    if ((payment.mode ?? 'test') !== this.ledger.mode)
      throw new Error('Payment mode does not match wallet');
    const eventRef = this.collection('walletPaymentEvents').doc(
      z
        .string()
        .regex(/^(evt_|reconciliation_)[A-Za-z0-9_]+$/)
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
      if (
        this.ledger.mode === 'test' &&
        topUp.status !== 'pending' &&
        topUp.status !== payment.outcome
      )
        throw new WalletConflict();
      const creditNow =
        payment.outcome === 'paid' &&
        topUp.status !== 'paid' &&
        !operationSnapshot.exists;
      if (creditNow) {
        const account = StoredAccountSchema.parse(accountSnapshot.data());
        const timestamp = now.toISOString();
        const deficitPaid = Math.min(account.creditDeficit ?? 0, topUp.credits);
        const next = {
          ...account,
          availableCredits:
            account.availableCredits + topUp.credits - deficitPaid,
          ...(account.creditDeficit !== undefined
            ? { creditDeficit: account.creditDeficit - deficitPaid }
            : {}),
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
          availableDelta: topUp.credits - deficitPaid,
          reservedDelta: 0,
        });
      }
      transaction.update(ref, {
        sessionId: payment.sessionId,
        status: topUp.status === 'paid' ? 'paid' : payment.outcome,
      });
      if (!binding.exists)
        transaction.create(sessionRef, { topUpId: payment.topUpId });
      transaction.create(eventRef, payment);
    });
  }

  // Suggestions

  private suggestionRef(id: string) {
    return this.collection('walletSuggestions').doc(
      SuggestionPurchaseIdSchema.parse(id),
    );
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
      if (account.availableCredits < cost || (account.creditDeficit ?? 0) > 0)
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
   * releases it when an undeliverable suggestion is discarded. Idempotent.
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
      const deficitPaid =
        action === 'release'
          ? Math.min(account.creditDeficit ?? 0, current.cost)
          : 0;
      const availableDelta =
        action === 'release' ? current.cost - deficitPaid : 0;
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
        ...(account.creditDeficit !== undefined
          ? { creditDeficit: account.creditDeficit - deficitPaid }
          : {}),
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
    const snapshot = await this.collection('walletSuggestions')
      .where('settled', '==', false)
      .orderBy('sequence')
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

  async allowRequest(
    userId: string,
    kind: 'topup' | 'suggestion',
    now: number,
  ) {
    if (this.ledger.mode !== 'live') return true;
    const ref = this.ledger.accountRef(userId).collection('limits').doc(kind);
    return this.firestore.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      const bucket = Math.floor(now / 60_000);
      const count =
        current?.bucket === bucket
          ? z.number().int().nonnegative().parse(current.count)
          : 0;
      if (count >= 10) return false;
      tx.set(ref, { bucket, count: count + 1 });
      return true;
    });
  }

  async claimReconciliation(id: string, owner: string, now: number) {
    const ref = this.topUpRef(id);
    return this.firestore.runTransaction(async (tx) => {
      const topUp = TopUpSchema.parse((await tx.get(ref)).data());
      if ((topUp.reconciliationUntil ?? 0) > now)
        throw new Error('Payment reconciliation is already running');
      tx.update(ref, {
        reconciliationOwner: owner,
        reconciliationUntil: now + 60_000,
      });
    });
  }

  async releaseReconciliation(id: string, owner: string) {
    const ref = this.topUpRef(id);
    await this.firestore.runTransaction(async (tx) => {
      const topUp = TopUpSchema.parse((await tx.get(ref)).data());
      if (topUp.reconciliationOwner === owner)
        tx.update(ref, { reconciliationOwner: null, reconciliationUntil: 0 });
    });
  }

  async reconcile(
    id: string,
    owner: string,
    position: FinancialPosition,
    now: Date,
  ) {
    if (this.ledger.mode !== 'live')
      throw new Error('Financial adjustments require live wallet isolation');
    const topUpRef = this.topUpRef(id);
    const known = await this.findTopUp(id);
    if (!known) throw new WalletConflict();
    await this.ledger.getOrCreateAccount(known.userId, now);
    const accountRef = this.ledger.accountRef(known.userId);
    const queueRef = this.queueRef();
    await this.firestore.runTransaction(async (tx) => {
      const [purchase, accountSnapshot, queueSnapshot] = await Promise.all([
        tx.get(topUpRef),
        tx.get(accountRef),
        tx.get(queueRef),
      ]);
      const topUp = TopUpSchema.parse(purchase.data());
      if (
        topUp.reconciliationOwner !== owner ||
        (topUp.reconciliationUntil ?? 0) <= now.getTime()
      )
        throw new Error('Payment reconciliation ownership lost');
      if (topUp.status !== 'paid')
        throw new Error('Payment must be credited before adjustment');
      const account = StoredAccountSchema.parse(accountSnapshot.data());
      const target = reversedCredits(topUp.credits, topUp.amount, position);
      const previous = topUp.revokedCredits ?? 0;
      const delta = target - previous;
      if (delta === 0) return;
      const queue = queueSnapshot.exists
        ? QueueStateSchema.parse(queueSnapshot.data())
        : { lastApplied: 0, lastEnqueued: 0 };
      if (queue.lastEnqueued - queue.lastApplied > 100)
        throw new Error('Intervention queue exceeds its limit');
      const entryRefs = [];
      for (
        let sequence = queue.lastApplied + 1;
        sequence <= queue.lastEnqueued;
        sequence++
      )
        entryRefs.push(
          queueRef
            .collection('entries')
            .doc(String(sequence).padStart(16, '0')),
        );
      const entries = entryRefs.length ? await tx.getAll(...entryRefs) : [];
      const suggestionRefs = entries
        .map((entry) => QueuedInterventionSchema.parse(entry.data()))
        .filter((entry) => entry.userId === known.userId)
        .map((entry) =>
          this.suggestionRef(ownedId(entry.userId, entry.idempotencyKey)),
        );
      const candidates = suggestionRefs.length
        ? await tx.getAll(...suggestionRefs)
        : [];
      const suggestions = candidates
        .filter((doc) => doc.exists)
        .map((doc) => ({
          ref: doc.ref,
          value: SuggestionSchema.parse(doc.data()),
        }))
        .filter(({ value }) => !value.settled)
        .sort((a, b) => b.value.sequence - a.value.sequence);
      const refs = suggestions.map(({ value }) =>
        accountRef.collection('reservations').doc(`suggestion-${value.id}`),
      );
      const reservations = refs.length ? await tx.getAll(...refs) : [];
      let available = account.availableCredits;
      let reserved = account.reservedCredits;
      let deficit = account.creditDeficit ?? 0;
      const timestamp = now.toISOString();
      const auditRef = this.collection('walletFinancialAdjustments').doc();
      for (let i = 0; i < suggestions.length && delta > available; i++) {
        const suggestion = suggestions[i];
        const reservationSnapshot = reservations[i];
        if (!suggestion || !reservationSnapshot)
          throw new Error('Missing wallet reservation');
        const reservation = StoredReservationSchema.parse(
          reservationSnapshot.data(),
        );
        if (
          reservation.status !== 'held' ||
          reservation.amount !== suggestion.value.cost
        )
          throw new Error('Wallet reservation mismatch');
        available += reservation.amount;
        reserved -= reservation.amount;
        tx.update(suggestion.ref, { settled: true, outcome: 'released' });
        tx.update(reservationSnapshot.ref, {
          status: 'released',
          updatedAt: timestamp,
        });
        const key = `suggestion-release-${suggestion.value.id}`;
        const operation = toStoredOperation(
          key,
          'release',
          reservation.amount,
          `suggestion-${suggestion.value.id}`,
          timestamp,
          `suggestion:${suggestion.value.id}`,
        );
        tx.create(accountRef.collection('ledger').doc(key), {
          ...operation,
          availableDelta: reservation.amount,
          reservedDelta: -reservation.amount,
        });
        const sequenceId = String(suggestion.value.sequence).padStart(16, '0');
        tx.set(queueRef.collection('discarded').doc(sequenceId), {
          reason: 'payment-reversal',
          at: now.getTime(),
        });
      }
      const adjustmentAvailable = available;
      if (delta > 0) {
        const deduction = Math.min(available, delta);
        available -= deduction;
        deficit += delta - deduction;
      } else {
        const compensation = -delta;
        const deficitPaid = Math.min(deficit, compensation);
        deficit -= deficitPaid;
        available += compensation - deficitPaid;
      }
      balanceFromStoredAccount({
        ...account,
        availableCredits: available,
        reservedCredits: reserved,
        creditDeficit: deficit,
      });
      tx.update(accountRef, {
        availableCredits: available,
        reservedCredits: reserved,
        creditDeficit: deficit,
        updatedAt: timestamp,
      });
      // Touch the queue cursor even if unchanged to conflict with an in-flight worker.
      if (suggestions.length && delta > account.availableCredits)
        tx.set(queueRef, queue);
      tx.update(topUpRef, { revokedCredits: target });
      tx.create(auditRef, {
        topUpId: id,
        ...position,
        previous,
        target,
        at: timestamp,
      });
      const key = `adjustment-${auditRef.id}`;
      const operation = toStoredOperation(
        key,
        'adjustment',
        Math.abs(delta),
        null,
        timestamp,
        `topup:${id}`,
      );
      tx.create(accountRef.collection('operations').doc(key), operation);
      tx.create(accountRef.collection('ledger').doc(key), {
        ...operation,
        availableDelta: available - adjustmentAvailable,
        reservedDelta: 0,
      });
    });
  }
}
