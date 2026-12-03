import {
  RootInterventionRequestSchema,
  StoredSuggestionTextSchema,
} from '@five-people/contracts';
import type { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

export const QueueStateSchema = z
  .object({
    lastEnqueued: z.number().int().nonnegative(),
    lastApplied: z.number().int().nonnegative(),
    lastAppliedAt: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine((state) => state.lastApplied <= state.lastEnqueued);

export const QueuedInterventionSchema = RootInterventionRequestSchema.extend({
  text: StoredSuggestionTextSchema,
  sequence: z.number().int().positive(),
  userId: z.string().min(1).max(128),
}).strict();

export class InterventionQueueError extends Error {
  readonly code: 'full' | 'conflict' | 'discarded';

  constructor(code: 'full' | 'conflict' | 'discarded') {
    super(
      code === 'full'
        ? 'Intervention queue is full'
        : code === 'discarded'
          ? 'Intervention was discarded when the episode restarted'
          : 'Idempotency key conflict',
    );
    this.code = code;
  }
}

export function writeSuggestionQueueEntry(
  transaction: Transaction,
  queueRef: DocumentReference,
  queue: z.infer<typeof QueueStateSchema>,
  userId: string,
  request: z.infer<typeof RootInterventionRequestSchema>,
  operationId = request.idempotencyKey,
) {
  RootInterventionRequestSchema.parse(request);
  if (queue.lastEnqueued - queue.lastApplied >= 100)
    throw new InterventionQueueError('full');
  const entry = QueuedInterventionSchema.parse({
    ...request,
    userId,
    sequence: queue.lastEnqueued + 1,
  });
  transaction.set(queueRef, { ...queue, lastEnqueued: entry.sequence });
  transaction.create(
    queueRef
      .collection('entries')
      .doc(String(entry.sequence).padStart(16, '0')),
    entry,
  );
  transaction.create(queueRef.collection('operations').doc(operationId), entry);
  return entry;
}
