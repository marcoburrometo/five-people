import { createHash } from 'node:crypto';
import {
  type SuggestionCheckoutRequest,
  SuggestionCheckoutRequestSchema,
  SuggestionPurchaseIdSchema,
  SuggestionPurchaseViewSchema,
} from '@five-people/contracts';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  QueueStateSchema,
  writeSuggestionQueueEntry,
} from './suggestion-queue.ts';

export const MODERATION_POLICY = 'edgy-v1';
export const CHECKOUT_LIFETIME_MS = 60 * 60 * 1000;

const PurchaseSchema = SuggestionCheckoutRequestSchema.extend({
  id: SuggestionPurchaseIdSchema,
  userId: z.string().min(1).max(128),
  amount: z.number().int().positive().max(99_999_999),
  currency: z.string().regex(/^[a-z]{3}$/),
  moderationPolicy: z.literal(MODERATION_POLICY),
  createdAt: z.number().int().nonnegative(),
  status: z.enum(['pending', 'paid', 'expired', 'failed']),
  sessionId: z.string().nullable(),
  checkoutUrl: z.url().nullable(),
  sequence: z.number().int().positive().nullable(),
}).strict();
export type SuggestionPurchase = z.infer<typeof PurchaseSchema>;

export class SuggestionPaymentConflict extends Error {
  constructor() {
    super('Suggestion purchase conflicts or is unavailable');
  }
}

export function suggestionPurchaseId(userId: string, idempotencyKey: string) {
  return createHash('sha256')
    .update(JSON.stringify([userId, idempotencyKey]))
    .digest('hex');
}

export interface VerifiedSuggestionPayment {
  eventId: string;
  purchaseId: string;
  sessionId: string;
  amount: number;
  currency: string;
  outcome: 'paid' | 'expired' | 'failed';
}

export class FirestoreSuggestionPayments {
  private readonly firestore: Firestore;

  constructor(firestore: Firestore) {
    this.firestore = firestore;
  }

  private ref(id: string) {
    return this.firestore
      .collection('suggestionPurchases')
      .doc(SuggestionPurchaseIdSchema.parse(id));
  }

  async find(id: string): Promise<SuggestionPurchase | undefined> {
    const snapshot = await this.ref(id).get();
    return snapshot.exists ? PurchaseSchema.parse(snapshot.data()) : undefined;
  }

  async reserve(
    userId: string,
    request: SuggestionCheckoutRequest,
    quote: { amount: number; currency: string },
    now: number,
  ): Promise<SuggestionPurchase> {
    const command = SuggestionCheckoutRequestSchema.parse(request);
    const id = suggestionPurchaseId(userId, command.idempotencyKey);
    const ref = this.ref(id);
    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists) {
        const existing = PurchaseSchema.parse(snapshot.data());
        if (existing.userId !== userId || existing.text !== command.text)
          throw new SuggestionPaymentConflict();
        return existing;
      }
      const purchase = PurchaseSchema.parse({
        ...command,
        ...quote,
        id,
        userId,
        moderationPolicy: MODERATION_POLICY,
        createdAt: now,
        status: 'pending',
        sessionId: null,
        checkoutUrl: null,
        sequence: null,
      });
      transaction.create(ref, purchase);
      return purchase;
    });
  }

  async bindSession(id: string, sessionId: string, checkoutUrl: string) {
    const ref = this.ref(id);
    const sessionRef = this.sessionRef(sessionId);
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, binding] = await Promise.all([
        transaction.get(ref),
        transaction.get(sessionRef),
      ]);
      const purchase = PurchaseSchema.parse(snapshot.data());
      if (binding.exists && binding.data()?.purchaseId !== id)
        throw new SuggestionPaymentConflict();
      if (purchase.sessionId && purchase.sessionId !== sessionId)
        throw new SuggestionPaymentConflict();
      const next = PurchaseSchema.parse({
        ...purchase,
        sessionId,
        checkoutUrl,
      });
      transaction.set(ref, next);
      if (!binding.exists) transaction.create(sessionRef, { purchaseId: id });
      return next;
    });
  }

  async view(purchase: SuggestionPurchase) {
    let status: string = purchase.status;
    if (purchase.sequence !== null) {
      const queueRef = this.firestore
        .collection('rootInterventionQueue')
        .doc('state');
      const discardedRef = queueRef
        .collection('discarded')
        .doc(String(purchase.sequence).padStart(16, '0'));
      const [queue, discarded] = await this.firestore.runTransaction(
        (transaction) =>
          Promise.all([
            transaction.get(queueRef),
            transaction.get(discardedRef),
          ]),
      );
      if (discarded.exists) status = 'discarded';
      else if (
        QueueStateSchema.parse(queue.data()).lastApplied >= purchase.sequence
      )
        status = 'applied';
    }
    return SuggestionPurchaseViewSchema.parse({
      id: purchase.id,
      status,
      amount: purchase.amount,
      currency: purchase.currency,
      checkoutUrl: status === 'pending' ? purchase.checkoutUrl : null,
      sequence: purchase.sequence,
    });
  }

  async confirm(payment: VerifiedSuggestionPayment): Promise<void> {
    const ref = this.ref(payment.purchaseId);
    const sessionRef = this.sessionRef(payment.sessionId);
    const eventRef = this.firestore.collection('suggestionPaymentEvents').doc(
      z
        .string()
        .regex(/^evt_[A-Za-z0-9_]+$/)
        .parse(payment.eventId),
    );
    const queueRef = this.firestore
      .collection('rootInterventionQueue')
      .doc('state');
    await this.firestore.runTransaction(async (transaction) => {
      const [purchaseSnapshot, eventSnapshot, queueSnapshot, binding] =
        await Promise.all([
          transaction.get(ref),
          transaction.get(eventRef),
          transaction.get(queueRef),
          transaction.get(sessionRef),
        ]);
      const purchase = PurchaseSchema.parse(purchaseSnapshot.data());
      if (
        (binding.exists && binding.data()?.purchaseId !== payment.purchaseId) ||
        (purchase.sessionId !== null &&
          purchase.sessionId !== payment.sessionId) ||
        purchase.amount !== payment.amount ||
        purchase.currency !== payment.currency
      )
        throw new SuggestionPaymentConflict();
      if (eventSnapshot.exists) {
        const existing = eventSnapshot.data();
        if (
          existing?.purchaseId !== payment.purchaseId ||
          existing?.sessionId !== payment.sessionId ||
          existing?.outcome !== payment.outcome
        )
          throw new SuggestionPaymentConflict();
        return;
      }
      if (purchase.status !== 'pending' && purchase.status !== payment.outcome)
        throw new SuggestionPaymentConflict();
      let sequence = purchase.sequence;
      if (payment.outcome === 'paid' && sequence === null) {
        const queue = queueSnapshot.exists
          ? QueueStateSchema.parse(queueSnapshot.data())
          : { lastEnqueued: 0, lastApplied: 0 };
        sequence = writeSuggestionQueueEntry(
          transaction,
          queueRef,
          queue,
          purchase.userId,
          { idempotencyKey: purchase.idempotencyKey, text: purchase.text },
          `paid-${purchase.id}`,
        ).sequence;
      }
      transaction.update(ref, {
        sessionId: payment.sessionId,
        status: payment.outcome,
        sequence,
      });
      if (!binding.exists)
        transaction.create(sessionRef, { purchaseId: payment.purchaseId });
      transaction.create(eventRef, payment);
    });
  }

  private sessionRef(id: string) {
    return this.firestore.collection('suggestionCheckoutSessions').doc(
      z
        .string()
        .regex(/^cs_test_[A-Za-z0-9_]+$/)
        .parse(id),
    );
  }
}
