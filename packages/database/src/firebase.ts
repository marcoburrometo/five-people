import {
  type AgentPrivateState,
  AgentPrivateStateSchema,
  type PublicSnapshot,
  PublicSnapshotSchema,
  type PublicWorldEvent,
  PublicWorldEventSchema,
  RootInterventionRequestSchema,
  toPublicWorldEvent,
  type WorldEvent,
  WorldEventSchema,
  type WorldState,
  WorldStateSchema,
} from '@five-people/contracts';
import { type App, getApps, initializeApp } from 'firebase-admin/app';
import { type Auth, getAuth } from 'firebase-admin/auth';
import { type Firestore, getFirestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { SimulationCheckpoint, SimulationReader } from './index.js';

const QueueStateSchema = z
  .object({
    lastEnqueued: z.number().int().nonnegative(),
    lastApplied: z.number().int().nonnegative(),
  })
  .strict()
  .refine((state) => state.lastApplied <= state.lastEnqueued);

const QueuedInterventionSchema = RootInterventionRequestSchema.extend({
  sequence: z.number().int().positive(),
  userId: z.string().min(1).max(128),
}).strict();
export type QueuedIntervention = z.infer<typeof QueuedInterventionSchema>;

export class InterventionQueueError extends Error {
  readonly code: 'full' | 'conflict';

  constructor(code: 'full' | 'conflict') {
    super(
      code === 'full'
        ? 'Intervention queue is full'
        : 'Idempotency key conflict',
    );
    this.code = code;
  }
}

export interface WorkerLease {
  workerId: string | null;
  fencingToken: number;
  expiresAt: number;
}

export interface FencedSimulationRepository
  extends SimulationReader<WorldState, WorldEvent> {
  commitEvent(
    event: WorldEvent,
    state: WorldState,
    publicSnapshot: PublicSnapshot,
    fencingToken: number,
    privateAgentStates?: Readonly<Record<string, unknown>>,
    now?: number,
    intervention?: QueuedIntervention,
  ): Promise<boolean>;
  saveCheckpoint(
    checkpoint: SimulationCheckpoint<WorldState>,
    fencingToken: number,
    now?: number,
  ): Promise<void>;
  acquireWorkerLease(
    episodeId: string,
    workerId: string,
    durationMs: number,
    now?: number,
  ): Promise<WorkerLease | undefined>;
  renewWorkerLease(
    episodeId: string,
    workerId: string,
    fencingToken: number,
    durationMs: number,
    now?: number,
  ): Promise<WorkerLease | undefined>;
  releaseWorkerLease(
    episodeId: string,
    workerId: string,
    fencingToken: number,
    now?: number,
  ): Promise<boolean>;
}

function documentId(value: string, label: string): string {
  if (!value) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return encodeURIComponent(value);
}

function checkpointId(sequence: number): string {
  return String(sequence).padStart(16, '0');
}

function structurallyEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => structurallyEqual(value, right[index]))
    );
  }
  if (
    typeof left === 'object' &&
    left !== null &&
    typeof right === 'object' &&
    right !== null
  ) {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord).sort();
    const rightKeys = Object.keys(rightRecord).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) =>
          key === rightKeys[index] &&
          structurallyEqual(leftRecord[key], rightRecord[key]),
      )
    );
  }
  return false;
}

function assertFencingToken(token: number): void {
  if (!Number.isSafeInteger(token) || token < 1) {
    throw new TypeError('A positive fencing token is required');
  }
}

function assertLease(
  lease: WorkerLease | undefined,
  fencingToken: number,
  now: number,
): void {
  if (
    !lease ||
    lease.fencingToken !== fencingToken ||
    lease.workerId === null ||
    lease.expiresAt <= now
  ) {
    throw new Error('Worker lease is expired or has been fenced');
  }
}

export function initializeFirebaseAdminApp(
  projectId = process.env.FIREBASE_PROJECT_ID,
): App {
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID must be configured');
  }
  return (
    getApps().find((candidate) => candidate.name === 'five-people') ??
    initializeApp({ projectId }, 'five-people')
  );
}

export function initializeFirebaseAdmin(
  projectId = process.env.FIREBASE_PROJECT_ID,
): Firestore {
  return getFirestore(initializeFirebaseAdminApp(projectId));
}

export function initializeFirebaseAdminAuth(
  projectId = process.env.FIREBASE_PROJECT_ID,
): Auth {
  return getAuth(initializeFirebaseAdminApp(projectId));
}

export class FirestoreSimulationRepository
  implements FencedSimulationRepository
{
  private readonly firestore: Firestore;

  constructor(firestore: Firestore) {
    this.firestore = firestore;
  }

  async commitEvent(
    event: WorldEvent,
    state: WorldState,
    publicSnapshot: PublicSnapshot,
    fencingToken: number,
    privateAgentStates: Readonly<Record<string, unknown>> = {},
    now = Date.now(),
    intervention?: QueuedIntervention,
  ): Promise<boolean> {
    const validEvent = WorldEventSchema.parse(event);
    const validState = WorldStateSchema.parse(state);
    const validSnapshot = PublicSnapshotSchema.parse(publicSnapshot);
    const publicEvent: PublicWorldEvent = PublicWorldEventSchema.parse(
      toPublicWorldEvent(validEvent),
    );
    if (
      validState.episodeId !== validEvent.episodeId ||
      validState.sequence !== validEvent.sequence ||
      validSnapshot.episodeId !== validEvent.episodeId ||
      validSnapshot.sequence !== validEvent.sequence
    ) {
      throw new TypeError(
        'Event, state, and public snapshot metadata must match',
      );
    }
    assertFencingToken(fencingToken);
    if (
      (validEvent.type === 'root.intervention') !==
      (intervention !== undefined)
    ) {
      throw new TypeError('Root events require their queued intervention');
    }
    if (intervention) {
      QueuedInterventionSchema.parse(intervention);
      if (
        validEvent.type !== 'root.intervention' ||
        validEvent.eventId !== `root-${intervention.sequence}` ||
        validEvent.payload.text !== intervention.text
      )
        throw new TypeError('Intervention event does not match the queue');
    }

    const episode = this.episodeRef(validEvent.episodeId);
    const eventRef = episode
      .collection('events')
      .doc(documentId(validEvent.eventId, 'Event ID'));
    const publicEventRef = episode
      .collection('publicEvents')
      .doc(documentId(validEvent.eventId, 'Event ID'));
    const publicSnapshotRef = episode
      .collection('publicSnapshots')
      .doc(checkpointId(validSnapshot.sequence));
    const leaseRef = episode.collection('leases').doc('simulation');
    const recordsMemories =
      validEvent.type === 'root.intervention' ||
      (validEvent.type === 'action.applied' &&
        validEvent.payload.recordMemories === true);
    const updates = { ...privateAgentStates };
    if (recordsMemories) {
      for (const agent of validState.agents) {
        if (
          Object.hasOwn(updates, agent.id) &&
          !structurallyEqual(updates[agent.id], agent.private)
        ) {
          throw new TypeError(
            'Private state does not match the committed world',
          );
        }
        updates[agent.id] = agent.private;
      }
    }
    const privateStateRefs = Object.entries(updates).map(
      ([agentId, privateState]) => {
        if (!validState.agents.some((agent) => agent.id === agentId)) {
          throw new TypeError(
            `Private state references unknown agent: ${agentId}`,
          );
        }
        return {
          agentId,
          state: AgentPrivateStateSchema.parse(privateState),
          ref: episode
            .collection('privateAgents')
            .doc(documentId(agentId, 'Agent ID')),
        };
      },
    );

    return this.firestore.runTransaction(async (transaction) => {
      const queueRef = this.firestore
        .collection('rootInterventionQueue')
        .doc('state');
      const entryRef = intervention
        ? queueRef
            .collection('entries')
            .doc(checkpointId(intervention.sequence))
        : undefined;
      const [
        episodeSnapshot,
        eventSnapshot,
        leaseSnapshot,
        queueSnapshot,
        entrySnapshot,
      ] = await Promise.all([
        transaction.get(episode),
        transaction.get(eventRef),
        transaction.get(leaseRef),
        intervention ? transaction.get(queueRef) : Promise.resolve(undefined),
        entryRef ? transaction.get(entryRef) : Promise.resolve(undefined),
      ]);
      assertLease(
        leaseSnapshot.data() as WorkerLease | undefined,
        fencingToken,
        now,
      );
      if (eventSnapshot.exists) {
        const storedEvent = WorldEventSchema.parse(eventSnapshot.data());
        if (!structurallyEqual(storedEvent, validEvent)) {
          throw new Error(`Conflicting event ID: ${validEvent.eventId}`);
        }
        return false;
      }
      if (intervention) {
        const queue = QueueStateSchema.parse(queueSnapshot?.data());
        const entry = QueuedInterventionSchema.parse(entrySnapshot?.data());
        if (
          queue.lastApplied + 1 !== intervention.sequence ||
          !structurallyEqual(entry, intervention)
        ) {
          throw new Error('Intervention queue cursor or entry changed');
        }
        transaction.update(queueRef, { lastApplied: intervention.sequence });
      }

      const latestSequence = episodeSnapshot.data()?.latestSequence ?? 0;
      if (validEvent.sequence !== latestSequence + 1) {
        throw new Error(
          `Expected event sequence ${latestSequence + 1}, received ${validEvent.sequence}`,
        );
      }

      transaction.create(eventRef, validEvent);
      transaction.create(publicEventRef, publicEvent);
      transaction.set(publicSnapshotRef, validSnapshot);
      transaction.set(
        episode,
        {
          latestSequence: validEvent.sequence,
          state: validState,
          updatedAt: validEvent.occurredAt,
          lastFencingToken: fencingToken,
        },
        { merge: true },
      );
      for (const { agentId, state: privateState, ref } of privateStateRefs) {
        transaction.set(
          ref,
          {
            episodeId: validEvent.episodeId,
            agentId,
            sequence: validEvent.sequence,
            state: privateState,
          },
          { merge: true },
        );
      }
      return true;
    });
  }

  async enqueueRootIntervention(
    userId: string,
    value: unknown,
  ): Promise<{ sequence: number; duplicate: boolean }> {
    const request = RootInterventionRequestSchema.parse(value);
    if (!userId || userId.length > 128) throw new TypeError('Invalid user ID');
    const queueRef = this.firestore
      .collection('rootInterventionQueue')
      .doc('state');
    const operationRef = queueRef
      .collection('operations')
      .doc(request.idempotencyKey);
    return this.firestore.runTransaction(async (transaction) => {
      const [queueSnapshot, operationSnapshot] = await Promise.all([
        transaction.get(queueRef),
        transaction.get(operationRef),
      ]);
      if (operationSnapshot.exists) {
        const existing = QueuedInterventionSchema.parse(
          operationSnapshot.data(),
        );
        if (existing.userId !== userId || existing.text !== request.text) {
          throw new InterventionQueueError('conflict');
        }
        return { sequence: existing.sequence, duplicate: true };
      }
      const queue = queueSnapshot.exists
        ? QueueStateSchema.parse(queueSnapshot.data())
        : { lastEnqueued: 0, lastApplied: 0 };
      if (queue.lastEnqueued - queue.lastApplied >= 100) {
        throw new InterventionQueueError('full');
      }
      const entry = QueuedInterventionSchema.parse({
        ...request,
        userId,
        sequence: queue.lastEnqueued + 1,
      });
      transaction.set(queueRef, { ...queue, lastEnqueued: entry.sequence });
      transaction.create(
        queueRef.collection('entries').doc(checkpointId(entry.sequence)),
        entry,
      );
      transaction.create(operationRef, entry);
      return { sequence: entry.sequence, duplicate: false };
    });
  }

  async nextRootIntervention(): Promise<QueuedIntervention | undefined> {
    const queueRef = this.firestore
      .collection('rootInterventionQueue')
      .doc('state');
    const snapshot = await queueRef.get();
    if (!snapshot.exists) return undefined;
    const queue = QueueStateSchema.parse(snapshot.data());
    if (queue.lastApplied === queue.lastEnqueued) return undefined;
    const entry = await queueRef
      .collection('entries')
      .doc(checkpointId(queue.lastApplied + 1))
      .get();
    return QueuedInterventionSchema.parse(entry.data());
  }

  async readEventsAfter(
    episodeId: string,
    sequence: number,
  ): Promise<WorldEvent[]> {
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new TypeError('Sequence must be a non-negative safe integer');
    }
    const snapshot = await this.episodeRef(episodeId)
      .collection('events')
      .where('sequence', '>', sequence)
      .orderBy('sequence', 'asc')
      .get();
    return snapshot.docs.map((document) =>
      WorldEventSchema.parse(document.data()),
    );
  }

  async readPublicEventsAfter(
    episodeId: string,
    sequence: number,
    limit?: number,
  ): Promise<PublicWorldEvent[]> {
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new TypeError('Sequence must be a non-negative safe integer');
    }
    if (
      limit !== undefined &&
      (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
    ) {
      throw new TypeError('Limit must be an integer between 1 and 1000');
    }
    let query = this.episodeRef(episodeId)
      .collection('publicEvents')
      .where('sequence', '>', sequence)
      .orderBy('sequence', 'asc');
    if (limit !== undefined) query = query.limit(limit);
    const snapshot = await query.get();
    return snapshot.docs.map((document) =>
      PublicWorldEventSchema.parse(document.data()),
    );
  }

  async loadCurrentState(episodeId: string): Promise<WorldState | undefined> {
    const snapshot = await this.episodeRef(episodeId).get();
    const state = snapshot.get('state');
    return state === undefined ? undefined : WorldStateSchema.parse(state);
  }

  async loadLatestPublicSnapshot(
    episodeId: string,
  ): Promise<PublicSnapshot | undefined> {
    const snapshot = await this.episodeRef(episodeId)
      .collection('publicSnapshots')
      .orderBy('sequence', 'desc')
      .limit(1)
      .get();
    const document = snapshot.docs[0];
    return document ? PublicSnapshotSchema.parse(document.data()) : undefined;
  }

  async loadPrivateAgentState(
    episodeId: string,
    agentId: string,
  ): Promise<AgentPrivateState | undefined> {
    const snapshot = await this.episodeRef(episodeId)
      .collection('privateAgents')
      .doc(documentId(agentId, 'Agent ID'))
      .get();
    return snapshot.exists
      ? AgentPrivateStateSchema.parse(snapshot.get('state'))
      : undefined;
  }

  async saveCheckpoint(
    checkpoint: SimulationCheckpoint<WorldState>,
    fencingToken: number,
    now = Date.now(),
  ): Promise<void> {
    const state = WorldStateSchema.parse(checkpoint.state);
    if (
      checkpoint.version !== 1 ||
      checkpoint.episodeId !== state.episodeId ||
      checkpoint.sequence !== state.sequence ||
      !Number.isFinite(Date.parse(checkpoint.capturedAt))
    ) {
      throw new TypeError('Checkpoint metadata does not match its state');
    }
    assertFencingToken(fencingToken);

    const episode = this.episodeRef(checkpoint.episodeId);
    const leaseRef = episode.collection('leases').doc('simulation');
    const checkpointRef = episode
      .collection('checkpoints')
      .doc(checkpointId(checkpoint.sequence));

    await this.firestore.runTransaction(async (transaction) => {
      const [episodeSnapshot, checkpointSnapshot, leaseSnapshot] =
        await Promise.all([
          transaction.get(episode),
          transaction.get(checkpointRef),
          transaction.get(leaseRef),
        ]);
      assertLease(
        leaseSnapshot.data() as WorkerLease | undefined,
        fencingToken,
        now,
      );
      const episodeData = episodeSnapshot.data();
      const latestSequence = episodeData?.latestSequence ?? 0;
      const latestCheckpointSequence = episodeData?.checkpointSequence ?? 0;
      if (checkpoint.sequence > latestSequence) {
        throw new Error('Checkpoint cannot be ahead of committed events');
      }
      if (checkpoint.sequence < latestCheckpointSequence) {
        throw new Error('Checkpoint sequence cannot move backwards');
      }
      if (checkpointSnapshot.exists) {
        const existing = checkpointSnapshot.data();
        if (!structurallyEqual(existing, checkpoint)) {
          throw new Error('Conflicting checkpoint at the same sequence');
        }
        return;
      }

      transaction.create(checkpointRef, checkpoint);
      transaction.set(
        episode,
        { checkpointSequence: checkpoint.sequence },
        { merge: true },
      );
    });
  }

  async loadCheckpoint(
    episodeId: string,
  ): Promise<SimulationCheckpoint<WorldState> | undefined> {
    const snapshot = await this.episodeRef(episodeId)
      .collection('checkpoints')
      .orderBy('sequence', 'desc')
      .limit(1)
      .get();
    const document = snapshot.docs[0];
    if (!document) {
      return undefined;
    }
    const data = document.data();
    const state = WorldStateSchema.parse(data.state);
    if (
      data.version !== 1 ||
      data.episodeId !== episodeId ||
      !Number.isSafeInteger(data.sequence) ||
      typeof data.capturedAt !== 'string' ||
      !Number.isFinite(Date.parse(data.capturedAt)) ||
      data.sequence !== state.sequence ||
      data.episodeId !== state.episodeId
    ) {
      throw new TypeError(
        'Stored checkpoint metadata does not match its state',
      );
    }
    return {
      version: 1,
      episodeId,
      sequence: data.sequence,
      capturedAt: data.capturedAt,
      state,
    };
  }

  async acquireWorkerLease(
    episodeId: string,
    workerId: string,
    durationMs: number,
    now = Date.now(),
  ): Promise<WorkerLease | undefined> {
    documentId(workerId, 'Worker ID');
    this.assertDuration(durationMs);
    const leaseRef = this.episodeRef(episodeId)
      .collection('leases')
      .doc('simulation');

    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(leaseRef);
      const current = snapshot.data() as WorkerLease | undefined;
      if (current && current.workerId !== null && current.expiresAt > now) {
        return undefined;
      }
      const lease: WorkerLease = {
        workerId,
        fencingToken: (current?.fencingToken ?? 0) + 1,
        expiresAt: now + durationMs,
      };
      transaction.set(leaseRef, lease);
      return lease;
    });
  }

  async renewWorkerLease(
    episodeId: string,
    workerId: string,
    fencingToken: number,
    durationMs: number,
    now = Date.now(),
  ): Promise<WorkerLease | undefined> {
    this.assertDuration(durationMs);
    const leaseRef = this.episodeRef(episodeId)
      .collection('leases')
      .doc('simulation');

    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(leaseRef);
      const current = snapshot.data() as WorkerLease | undefined;
      if (
        !current ||
        current.workerId !== workerId ||
        current.fencingToken !== fencingToken ||
        current.expiresAt <= now
      ) {
        return undefined;
      }
      const lease = { ...current, expiresAt: now + durationMs };
      transaction.set(leaseRef, lease);
      return lease;
    });
  }

  async releaseWorkerLease(
    episodeId: string,
    workerId: string,
    fencingToken: number,
    now = Date.now(),
  ): Promise<boolean> {
    const leaseRef = this.episodeRef(episodeId)
      .collection('leases')
      .doc('simulation');

    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(leaseRef);
      const current = snapshot.data() as WorkerLease | undefined;
      if (
        !current ||
        current.workerId !== workerId ||
        current.fencingToken !== fencingToken
      ) {
        return false;
      }
      transaction.set(leaseRef, {
        workerId: null,
        fencingToken,
        expiresAt: now,
      });
      return true;
    });
  }

  private episodeRef(episodeId: string) {
    return this.firestore
      .collection('episodes')
      .doc(documentId(episodeId, 'Episode ID'));
  }

  private assertDuration(durationMs: number): void {
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
      throw new TypeError('Lease duration must be a positive safe integer');
    }
  }
}
