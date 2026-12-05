import {
  type AgentPrivateState,
  AgentPrivateStateSchema,
  type PublicEpisodeRecap,
  PublicEpisodeRecapSchema,
  PublicEpisodeSchema,
  PublicPremiseTextSchema,
  type PublicSnapshot,
  PublicSnapshotSchema,
  PublicSuggestionQueueSchema,
  type PublicWorldEvent,
  PublicWorldEventSchema,
  ReviewedCastProfilesSchema,
  type RootEpisodeRestartRequest,
  RootEpisodeRestartRequestSchema,
  RootInterventionRequestSchema,
  ScenarioIdSchema,
  SocialInteractionSchema,
  StoredSuggestionTextSchema,
  type SuggestionPlan,
  SuggestionPlanSchema,
  toPublicSnapshot,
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
import {
  InterventionQueueError,
  QueuedInterventionSchema,
  QueueStateSchema,
  writeSuggestionQueueEntry,
} from './suggestion-queue.ts';

export { InterventionQueueError } from './suggestion-queue.ts';
export type QueuedIntervention = z.infer<typeof QueuedInterventionSchema>;
type PublicEpisode = z.infer<typeof PublicEpisodeSchema>;
const SUGGESTION_INTERVAL_MS = 30_000;
const DirectorQueueSchema = z
  .object({
    lastEnqueued: z.number().int().nonnegative(),
    lastApplied: z.number().int().nonnegative(),
    lastSignalAt: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine((value) => value.lastApplied <= value.lastEnqueued);
const DirectorJobSchema = z
  .object({
    sequence: z.number().int().positive(),
    source: z.enum(['root', 'speech']),
    text: z.string().min(1).max(500),
    durable: z.literal(true).optional(),
    legacy: z.literal(true).optional(),
    state: z.enum(['pending', 'done']).optional(),
    originEpisodeId: z.string().min(1).max(128).optional(),
    originEventId: z.string().min(1).max(128).optional(),
    queueSequence: z.number().int().positive().optional(),
    phase: z.enum(['social', 'plan']).optional(),
    plan: SuggestionPlanSchema.optional(),
    directInteraction: z
      .object({
        agentName: z.string().min(1).max(80),
        targetName: z.string().min(1).max(80),
        interaction: SocialInteractionSchema,
      })
      .strict()
      .optional(),
    physicalConsequence: z
      .object({
        episodeId: z.string().min(1).max(128),
        eventId: z.string().min(1).max(128),
        eventSequence: z.number().int().positive(),
        changeCount: z.number().int().min(1).max(5),
      })
      .strict()
      .optional(),
    retryAfter: z.number().int().nonnegative().optional(),
    retryReason: z
      .enum([
        'budget',
        'timeout',
        'provider-error',
        'invalid-output',
        'invalid-usage',
        'invalid-action',
        'unrelated',
      ])
      .optional(),
  })
  .strict();
export type DirectorJob = z.infer<typeof DirectorJobSchema>;
const DirectorOutcomeSchema = z.discriminatedUnion('outcome', [
  z
    .object({
      outcome: z.literal('applied'),
      at: z.number().int().nonnegative(),
      episodeId: z.string().min(1).max(128),
      eventId: z.string().min(1).max(128),
      eventSequence: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      outcome: z.enum(['none', 'unsupported', 'impossible', 'discarded']),
      at: z.number().int().nonnegative(),
    })
    .strict(),
]);

const ActiveEpisodeSchema = z.object({ episode: PublicEpisodeSchema }).strict();
const SimulationControlStateSchema = z
  .object({
    running: z.boolean(),
    revision: z.number().int().nonnegative(),
    viewersPresent: z.boolean().optional(),
    instanceOwner: z.uuid().optional(),
    sharedViewers: z
      .record(
        z.string().regex(/^[a-zA-Z0-9-]{1,128}$/),
        z.number().int().safe().nonnegative(),
      )
      .optional(),
  })
  .strict();
function simulationControlState(
  value: unknown,
): z.infer<typeof SimulationControlStateSchema> {
  return value === undefined
    ? { running: true, revision: 0 }
    : SimulationControlStateSchema.parse(value);
}
const RestartOperationSchema = RootEpisodeRestartRequestSchema.extend({
  text: StoredSuggestionTextSchema.optional(),
  userId: z.string().min(1).max(128),
  episodeId: z.string().min(1).max(128),
  setupFallback: z.literal(true).optional(),
}).strict();

export class EpisodeRestartConflictError extends Error {
  constructor() {
    super('Episode changed or idempotency key conflicts');
  }
}

function liveEpisodeId(data: unknown, now: number): string {
  if (!Number.isFinite(now)) throw new TypeError('Invalid current time');
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
  const defaultId = `episode-${new Date(dayStart).toISOString().slice(0, 10)}`;
  if (data === undefined) return defaultId;
  const { episode } = ActiveEpisodeSchema.parse(data);
  const start = Date.parse(episode.startsAt);
  const end = Date.parse(episode.endsAt);
  if (
    start >= dayStart &&
    start < dayStart + 86_400_000 &&
    end === dayStart + 86_400_000
  )
    return episode.id;
  return defaultId;
}

export interface WorkerLease {
  workerId: string | null;
  fencingToken: number;
  expiresAt: number;
  controlRevision?: number;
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
    director?: {
      job?: DirectorJob;
      signal?: string;
      compoundSocial?: boolean;
      planAdvance?: boolean;
    },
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
  control?: { running: boolean; revision: number },
): void {
  if (
    !lease ||
    lease.fencingToken !== fencingToken ||
    lease.workerId === null ||
    lease.expiresAt <= now ||
    (control !== undefined &&
      (!control.running || (lease.controlRevision ?? 0) !== control.revision))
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

export type EpisodeListing = {
  latestSequence: number;
  episode?: PublicEpisode;
  // Episodes created before public metadata was stored.
  legacy?: { id: string; startsAt: string; scenarioId: string };
};

export class FirestoreSimulationRepository
  implements FencedSimulationRepository
{
  private readonly firestore: Firestore;
  private readonly enforceCurrentEpisode: boolean;
  private readonly requireViewers: boolean;
  private readonly sharedPresence: boolean;
  private readonly idleSimulation: boolean;
  private readonly singleInstanceId: string | undefined;
  private readonly presenceClock: { now(): Date };
  private claimAttempted = false;

  constructor(
    firestore: Firestore,
    options?: {
      enforceCurrentEpisode?: boolean;
      requireViewers?: boolean;
      sharedPresence?: boolean;
      idleSimulation?: boolean;
      singleInstanceId?: string;
      presenceClock?: { now(): Date };
    },
  ) {
    this.firestore = firestore;
    this.enforceCurrentEpisode = options?.enforceCurrentEpisode === true;
    this.requireViewers = options?.requireViewers === true;
    this.sharedPresence = options?.sharedPresence === true;
    this.idleSimulation = options?.idleSimulation === true;
    this.singleInstanceId = options?.singleInstanceId;
    this.presenceClock = options?.presenceClock ?? { now: () => new Date() };
    if (this.requireViewers && !this.enforceCurrentEpisode)
      throw new TypeError('Viewer gating requires live episode enforcement');
    if (this.sharedPresence && !this.requireViewers)
      throw new TypeError('Shared presence requires viewer gating');
    if (
      this.singleInstanceId !== undefined &&
      (!z.uuid().safeParse(this.singleInstanceId).success ||
        !this.enforceCurrentEpisode ||
        !this.requireViewers ||
        this.sharedPresence)
    )
      throw new TypeError('Invalid single-instance ownership configuration');
  }

  private assertControlOwner(
    state: z.infer<typeof SimulationControlStateSchema>,
  ): void {
    if (state.instanceOwner !== this.singleInstanceId)
      throw new Error('Single-instance ownership is unavailable or fenced');
  }

  async claimSingleInstance(): Promise<void> {
    if (!this.singleInstanceId)
      throw new Error('Single-instance ownership is unavailable');
    if (this.claimAttempted)
      throw new Error(
        'Single-instance ownership may only be claimed at startup',
      );
    this.claimAttempted = true;
    const ref = this.firestore.collection('liveRoom').doc('control');
    await this.firestore.runTransaction(async (transaction) => {
      const state = simulationControlState((await transaction.get(ref)).data());
      if (state.sharedViewers !== undefined)
        throw new Error('Shared presence cannot be used by a single instance');
      transaction.set(ref, {
        ...state,
        instanceOwner: this.singleInstanceId,
        viewersPresent: false,
        revision: state.revision + 1,
      });
    });
  }

  async assertSingleInstanceOwnership(): Promise<void> {
    if (!this.singleInstanceId)
      throw new Error('Single-instance ownership is unavailable');
    const snapshot = await this.firestore
      .collection('liveRoom')
      .doc('control')
      .get();
    this.assertControlOwner(simulationControlState(snapshot.data()));
  }

  private effectiveControl(value: unknown) {
    const state = simulationControlState(value);
    this.assertControlOwner(state);
    if (!this.sharedPresence && state.sharedViewers !== undefined)
      throw new Error('Shared presence cannot be used by a local worker');
    const viewersPresent = this.sharedPresence
      ? state.viewersPresent === true &&
        this.hasSharedViewers(state.sharedViewers)
      : state.viewersPresent === true;
    return {
      running:
        state.running &&
        (!this.requireViewers || this.idleSimulation || viewersPresent),
      revision: state.revision,
    };
  }

  private presenceTime(): number {
    const now = this.presenceClock.now().getTime();
    if (!Number.isSafeInteger(now) || now < 0)
      throw new Error('Invalid shared presence clock');
    return now;
  }

  private hasSharedViewers(
    viewers: Record<string, number> | undefined,
    now = this.presenceTime(),
  ): boolean {
    return Object.values(viewers ?? {}).some((expiresAt) => expiresAt > now);
  }

  async sharedViewersPresent(): Promise<boolean> {
    if (!this.sharedPresence) throw new Error('Shared presence is unavailable');
    const snapshot = await this.firestore
      .collection('liveRoom')
      .doc('control')
      .get();
    const state = simulationControlState(snapshot.data());
    this.assertControlOwner(state);
    return (
      state.viewersPresent === true &&
      this.hasSharedViewers(state.sharedViewers)
    );
  }

  async setGatewayViewers(gatewayId: string, present: boolean): Promise<void> {
    if (!this.sharedPresence) throw new Error('Shared presence is unavailable');
    if (
      !/^[a-zA-Z0-9-]{1,128}$/.test(gatewayId) ||
      typeof present !== 'boolean'
    )
      throw new TypeError('Invalid gateway presence');
    const ref = this.firestore.collection('liveRoom').doc('control');
    await this.firestore.runTransaction(async (transaction) => {
      const state = simulationControlState((await transaction.get(ref)).data());
      this.assertControlOwner(state);
      const now = this.presenceTime();
      const wasPresent = this.hasSharedViewers(state.sharedViewers, now);
      const viewers = Object.fromEntries(
        Object.entries(state.sharedViewers ?? {}).filter(
          ([, expiresAt]) => expiresAt > now,
        ),
      );
      if (present) {
        if (
          !Object.hasOwn(viewers, gatewayId) &&
          Object.keys(viewers).length >= 1000
        )
          throw new Error('Shared presence capacity exceeded');
        viewers[gatewayId] = now + 45_000;
      } else {
        delete viewers[gatewayId];
      }
      const isPresent = this.hasSharedViewers(viewers, now);
      const changed =
        (state.viewersPresent ?? false) !== wasPresent ||
        wasPresent !== isPresent;
      transaction.set(ref, {
        ...state,
        viewersPresent: isPresent,
        sharedViewers: viewers,
        revision: state.revision + (changed ? 1 : 0),
      });
    });
  }

  async currentLiveEpisode(
    defaultEpisode: PublicEpisode,
    now: number,
  ): Promise<PublicEpisode> {
    const snapshot = await this.firestore
      .collection('liveRoom')
      .doc('current')
      .get();
    const data = snapshot.data();
    if (liveEpisodeId(data, now) === defaultEpisode.id) {
      const daily = await this.episodeRef(defaultEpisode.id).get();
      const saved = daily.get('dailyEpisode');
      return saved === undefined
        ? defaultEpisode
        : PublicEpisodeSchema.parse(saved);
    }
    return ActiveEpisodeSchema.parse(data).episode;
  }

  async claimDailyInitialization(
    episodeId: string,
    workerId: string,
    durationMs: number,
    now: number,
  ): Promise<number | undefined> {
    documentId(workerId, 'Worker ID');
    this.assertDuration(durationMs);
    const episode = this.episodeRef(episodeId);
    const checkpoint = episode.collection('checkpoints').doc(checkpointId(0));
    const lease = episode.collection('leases').doc('initialization');
    const active = this.firestore.collection('liveRoom').doc('current');
    const control = this.firestore.collection('liveRoom').doc('control');
    return this.firestore.runTransaction(async (transaction) => {
      const [
        checkpointSnapshot,
        leaseSnapshot,
        activeSnapshot,
        controlSnapshot,
      ] = await Promise.all([
        transaction.get(checkpoint),
        transaction.get(lease),
        transaction.get(active),
        transaction.get(control),
      ]);
      this.assertControlOwner(simulationControlState(controlSnapshot.data()));
      if (
        liveEpisodeId(activeSnapshot.data(), now) !== episodeId ||
        checkpointSnapshot.exists
      )
        return undefined;
      const previous = leaseSnapshot.exists
        ? z
            .object({
              workerId: z.string().min(1),
              fencingToken: z.number().int().positive().safe(),
              expiresAt: z.number().finite(),
            })
            .strict()
            .parse(leaseSnapshot.data())
        : undefined;
      if (previous && previous.expiresAt > now) return undefined;
      const token = (previous?.fencingToken ?? 0) + 1;
      assertFencingToken(token);
      transaction.set(lease, {
        workerId,
        fencingToken: token,
        expiresAt: now + durationMs,
      });
      return token;
    });
  }

  async initializeDailyEpisode(
    episodeValue: PublicEpisode,
    worldValue: WorldState,
    workerId: string,
    fencingToken: number,
    now: number,
    setupFallback: boolean,
  ): Promise<void> {
    const episode = PublicEpisodeSchema.parse(episodeValue);
    const world = WorldStateSchema.parse(worldValue);
    const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
    if (
      episode.id !==
        `episode-${new Date(dayStart).toISOString().slice(0, 10)}` ||
      Date.parse(episode.startsAt) !== dayStart ||
      Date.parse(episode.endsAt) !== dayStart + 86_400_000 ||
      world.episodeId !== episode.id ||
      world.sequence !== 0 ||
      world.updatedAt !== episode.startsAt ||
      !ScenarioIdSchema.safeParse(episode.scenarioId).success ||
      !world.map.id.startsWith(`scenario-${episode.scenarioId}-`) ||
      (episode.scenarioId === 'the-open-office'
        ? world.scenarioState !== undefined
        : world.scenarioState?.scenarioId !== episode.scenarioId)
    )
      throw new TypeError('Invalid daily initial episode');
    assertFencingToken(fencingToken);
    const episodeRef = this.episodeRef(episode.id);
    const checkpoint = episodeRef
      .collection('checkpoints')
      .doc(checkpointId(0));
    const lease = episodeRef.collection('leases').doc('initialization');
    const active = this.firestore.collection('liveRoom').doc('current');
    const control = this.firestore.collection('liveRoom').doc('control');
    const publicSnapshot = episodeRef
      .collection('publicSnapshots')
      .doc(checkpointId(0));
    await this.firestore.runTransaction(async (transaction) => {
      const [
        episodeSnapshot,
        checkpointSnapshot,
        leaseSnapshot,
        activeSnapshot,
        controlSnapshot,
      ] = await Promise.all([
        transaction.get(episodeRef),
        transaction.get(checkpoint),
        transaction.get(lease),
        transaction.get(active),
        transaction.get(control),
      ]);
      this.assertControlOwner(simulationControlState(controlSnapshot.data()));
      if (liveEpisodeId(activeSnapshot.data(), now) !== episode.id)
        throw new Error('Episode is no longer active');
      if (checkpointSnapshot.exists)
        throw new Error('Daily episode already initialized');
      const leaseData = leaseSnapshot.data();
      if (
        leaseData?.workerId !== workerId ||
        leaseData.fencingToken !== fencingToken ||
        typeof leaseData.expiresAt !== 'number' ||
        leaseData.expiresAt <= now
      )
        throw new Error('Initialization lease expired or fenced');
      if ((episodeSnapshot.data()?.latestSequence ?? 0) !== 0)
        throw new Error('Cannot initialize an episode with events');
      transaction.set(
        episodeRef,
        {
          dailyEpisode: episode,
          setupFallback,
          latestSequence: 0,
          checkpointSequence: 0,
          state: world,
          updatedAt: world.updatedAt,
        },
        { merge: true },
      );
      transaction.create(checkpoint, {
        version: 1,
        episodeId: episode.id,
        sequence: 0,
        capturedAt: world.updatedAt,
        state: world,
      });
      transaction.create(publicSnapshot, toPublicSnapshot(world));
    });
  }

  async dailySetupFallback(episodeId: string): Promise<boolean | undefined> {
    const snapshot = await this.episodeRef(episodeId).get();
    const value = snapshot.get('setupFallback');
    return value === undefined ? undefined : z.boolean().parse(value);
  }

  async initialSetupFallback(episodeId: string): Promise<boolean | undefined> {
    const match = /-r-([0-9a-f-]{36})$/i.exec(episodeId);
    if (!match?.[1]) return this.dailySetupFallback(episodeId);
    const operation = await this.firestore
      .collection('liveRoom')
      .doc('current')
      .collection('restarts')
      .doc(match[1])
      .get();
    if (!operation.exists) throw new Error('Restart record unavailable');
    const restart = RestartOperationSchema.parse(operation.data());
    if (restart.episodeId !== episodeId)
      throw new Error('Restart record does not match episode');
    return restart.setupFallback === true;
  }

  async listPublicEpisodes(limit: number): Promise<EpisodeListing[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new TypeError('Limit must be an integer between 1 and 100');
    const snapshot = await this.firestore
      .collection('episodes')
      .orderBy('updatedAt', 'desc')
      .limit(limit)
      .get();
    const listings: EpisodeListing[] = [];
    for (const document of snapshot.docs) {
      const listing = await this.episodeListing(document);
      if (listing) listings.push(listing);
    }
    return listings;
  }

  async publicEpisodeListing(
    episodeId: string,
  ): Promise<EpisodeListing | undefined> {
    return this.episodeListing(await this.episodeRef(episodeId).get());
  }

  private async episodeListing(document: {
    id: string;
    exists: boolean;
    data(): Record<string, unknown> | undefined;
  }): Promise<EpisodeListing | undefined> {
    const data = document.data();
    if (!document.exists || !data) return undefined;
    const id = decodeURIComponent(document.id);
    const latestSequence = data.latestSequence;
    if (
      typeof latestSequence !== 'number' ||
      !Number.isSafeInteger(latestSequence) ||
      latestSequence < 0
    )
      return undefined;
    const stored = data.publicEpisode ?? data.dailyEpisode;
    if (stored !== undefined) {
      const episode = PublicEpisodeSchema.parse(stored);
      return episode.id === id ? { episode, latestSequence } : undefined;
    }
    const initial = await this.loadInitialCheckpoint(id);
    if (!initial) return undefined;
    return {
      latestSequence,
      legacy: {
        id,
        startsAt: initial.updatedAt,
        scenarioId: initial.scenarioState?.scenarioId ?? 'the-open-office',
      },
    };
  }

  async loadEpisodeRecap(
    episodeId: string,
  ): Promise<PublicEpisodeRecap | undefined> {
    const snapshot = await this.episodeRef(episodeId)
      .collection('publicMetadata')
      .doc('recap')
      .get();
    if (!snapshot.exists) return undefined;
    const recap = PublicEpisodeRecapSchema.parse(snapshot.data());
    if (recap.episodeId !== episodeId)
      throw new TypeError('Recap belongs to a different episode');
    return recap;
  }

  // First writer wins so concurrent instances converge on one stored recap.
  async saveEpisodeRecap(
    recapValue: PublicEpisodeRecap,
  ): Promise<PublicEpisodeRecap> {
    const recap = PublicEpisodeRecapSchema.parse(recapValue);
    const ref = this.episodeRef(recap.episodeId)
      .collection('publicMetadata')
      .doc('recap');
    return this.firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      if (existing.exists)
        return PublicEpisodeRecapSchema.parse(existing.data());
      transaction.create(ref, recap);
      return recap;
    });
  }

  async loadLiveEpisodeRecap(
    episodeId: string,
    throughSequence: number,
  ): Promise<PublicEpisodeRecap | undefined> {
    const snapshot = await this.episodeRef(episodeId)
      .collection('publicMetadata')
      .doc('liveRecaps')
      .collection('boundaries')
      .doc(String(throughSequence))
      .get();
    if (!snapshot.exists) return undefined;
    const recap = PublicEpisodeRecapSchema.parse(snapshot.data());
    if (
      recap.episodeId !== episodeId ||
      recap.throughSequence !== throughSequence
    )
      throw new TypeError('Live recap belongs to a different episode boundary');
    return recap;
  }

  async saveLiveEpisodeRecap(
    recapValue: PublicEpisodeRecap,
  ): Promise<PublicEpisodeRecap> {
    const recap = PublicEpisodeRecapSchema.parse(recapValue);
    const ref = this.episodeRef(recap.episodeId)
      .collection('publicMetadata')
      .doc('liveRecaps')
      .collection('boundaries')
      .doc(String(recap.throughSequence));
    return this.firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      if (existing.exists)
        return PublicEpisodeRecapSchema.parse(existing.data());
      transaction.create(ref, recap);
      return recap;
    });
  }

  async publicPremise(episodeId: string): Promise<string | null> {
    const snapshot = await this.episodeRef(episodeId)
      .collection('publicMetadata')
      .doc('premise')
      .get();
    return snapshot.exists
      ? PublicPremiseTextSchema.parse(snapshot.data()?.text)
      : null;
  }

  async publishPremise(
    episodeId: string,
    text: string,
    now: number,
    audit?: { id: string; actorId: string; at: string },
  ): Promise<void> {
    const validText = PublicPremiseTextSchema.parse(text);
    const entry = audit
      ? z
          .object({
            id: z.uuid(),
            actorId: z.string().min(1).max(128),
            at: z.iso.datetime(),
          })
          .strict()
          .parse(audit)
      : undefined;
    const current = this.firestore.collection('liveRoom').doc('current');
    const premise = this.episodeRef(episodeId)
      .collection('publicMetadata')
      .doc('premise');
    await this.firestore.runTransaction(async (transaction) => {
      if (
        liveEpisodeId((await transaction.get(current)).data(), now) !==
        episodeId
      )
        throw new EpisodeRestartConflictError();
      transaction.set(premise, { text: validText });
      if (entry)
        transaction.create(
          this.firestore.collection('adminAudit').doc(entry.id),
          {
            actorId: entry.actorId,
            at: entry.at,
            action: 'publish-premise',
            episodeId,
          },
        );
    });
  }

  async reviewedCast(episodeId: string) {
    const snapshot = await this.episodeRef(episodeId)
      .collection('publicMetadata')
      .doc('cast')
      .get();
    return snapshot.exists
      ? ReviewedCastProfilesSchema.parse(snapshot.data()?.profiles)
      : null;
  }

  async publishCast(
    episodeId: string,
    profiles: unknown,
    now: number,
    audit?: { id: string; actorId: string; at: string },
  ): Promise<void> {
    const validProfiles = ReviewedCastProfilesSchema.parse(profiles);
    const entry = audit
      ? z
          .object({
            id: z.uuid(),
            actorId: z.string().min(1).max(128),
            at: z.iso.datetime(),
          })
          .strict()
          .parse(audit)
      : undefined;
    const current = this.firestore.collection('liveRoom').doc('current');
    const cast = this.episodeRef(episodeId)
      .collection('publicMetadata')
      .doc('cast');
    await this.firestore.runTransaction(async (transaction) => {
      if (
        liveEpisodeId((await transaction.get(current)).data(), now) !==
        episodeId
      )
        throw new EpisodeRestartConflictError();
      transaction.set(cast, { profiles: validProfiles });
      if (entry)
        transaction.create(
          this.firestore.collection('adminAudit').doc(entry.id),
          {
            actorId: entry.actorId,
            at: entry.at,
            action: 'publish-cast',
            episodeId,
          },
        );
    });
  }

  async simulationControl(): Promise<{ running: boolean }> {
    const snapshot = await this.firestore
      .collection('liveRoom')
      .doc('control')
      .get();
    const state = simulationControlState(snapshot.data());
    this.assertControlOwner(state);
    return { running: state.running };
  }

  async setSimulationRunning(running: boolean): Promise<{ running: boolean }> {
    if (typeof running !== 'boolean')
      throw new TypeError('Invalid simulation state');
    const ref = this.firestore.collection('liveRoom').doc('control');
    return this.firestore.runTransaction(async (transaction) => {
      const state = simulationControlState((await transaction.get(ref)).data());
      this.assertControlOwner(state);
      if (state.running !== running) {
        transaction.set(ref, {
          ...state,
          running,
          revision: state.revision + 1,
        });
      }
      return { running };
    });
  }

  async setSimulationRunningAsAdmin(
    running: boolean,
    audit: { id: string; actorId: string; at: string },
  ): Promise<{ running: boolean }> {
    if (typeof running !== 'boolean')
      throw new TypeError('Invalid simulation state');
    const entry = z
      .object({
        id: z.uuid(),
        actorId: z.string().min(1).max(128),
        at: z.iso.datetime(),
      })
      .strict()
      .parse(audit);
    const control = this.firestore.collection('liveRoom').doc('control');
    const record = this.firestore.collection('adminAudit').doc(entry.id);
    return this.firestore.runTransaction(async (transaction) => {
      const state = simulationControlState(
        (await transaction.get(control)).data(),
      );
      this.assertControlOwner(state);
      if (state.running !== running) {
        transaction.set(control, {
          ...state,
          running,
          revision: state.revision + 1,
        });
      }
      transaction.create(record, {
        actorId: entry.actorId,
        at: entry.at,
        action: 'simulation-control',
        running,
      });
      return { running };
    });
  }

  async setViewersPresent(
    viewersPresent: boolean,
    invalidate = false,
  ): Promise<void> {
    if (this.sharedPresence)
      throw new Error('Local viewer presence is unavailable in shared mode');
    if (typeof viewersPresent !== 'boolean')
      throw new TypeError('Invalid audience state');
    const ref = this.firestore.collection('liveRoom').doc('control');
    await this.firestore.runTransaction(async (transaction) => {
      const state = simulationControlState((await transaction.get(ref)).data());
      this.assertControlOwner(state);
      if (state.sharedViewers !== undefined)
        throw new Error('Shared presence cannot be changed by a local worker');
      if (invalidate || (state.viewersPresent ?? false) !== viewersPresent) {
        transaction.set(ref, {
          ...state,
          viewersPresent,
          revision: state.revision + 1,
        });
      }
    });
  }

  async restartLiveEpisode(
    userId: string,
    requestValue: RootEpisodeRestartRequest,
    episodeValue: PublicEpisode,
    initialValue: WorldState,
    stateValue: WorldState,
    eventValue?: WorldEvent,
    now = Date.now(),
    audit?: { id: string; actorId: string; at: string },
    setupFallback?: true,
  ): Promise<{ episodeId: string; duplicate: boolean; setupFallback?: true }> {
    const request = RootEpisodeRestartRequestSchema.parse(requestValue);
    const episode = PublicEpisodeSchema.parse(episodeValue);
    const initial = WorldStateSchema.parse(initialValue);
    const state = WorldStateSchema.parse(stateValue);
    const event =
      eventValue === undefined ? undefined : WorldEventSchema.parse(eventValue);
    if (!userId || userId.length > 128) throw new TypeError('Invalid user ID');
    const auditEntry = audit
      ? z
          .object({
            id: z.uuid(),
            actorId: z.literal(userId),
            at: z.iso.datetime(),
          })
          .strict()
          .parse(audit)
      : undefined;
    const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
    if (
      !Number.isFinite(now) ||
      episode.id !==
        `episode-${new Date(dayStart).toISOString().slice(0, 10)}-r-${request.idempotencyKey}` ||
      Date.parse(episode.startsAt) !== now ||
      Date.parse(episode.endsAt) !== dayStart + 86_400_000 ||
      initial.episodeId !== episode.id ||
      initial.sequence !== 0 ||
      initial.updatedAt !== episode.startsAt ||
      (request.scenarioId !== undefined &&
        (episode.scenarioId !== request.scenarioId ||
          !initial.map.id.startsWith(`scenario-${request.scenarioId}-`) ||
          (request.scenarioId === 'the-open-office'
            ? initial.scenarioState !== undefined
            : initial.scenarioState?.scenarioId !== request.scenarioId))) ||
      state.episodeId !== episode.id ||
      state.sequence !== (event ? 1 : 0) ||
      (request.text === undefined) !== (event === undefined) ||
      (event &&
        (event.type !== 'root.intervention' ||
          event.episodeId !== episode.id ||
          event.eventId !== `restart-${request.idempotencyKey}` ||
          event.sequence !== 1 ||
          event.occurredAt !== episode.startsAt ||
          event.payload.text !== request.text)) ||
      (!event && !structurallyEqual(initial, state))
    )
      throw new TypeError('Invalid initial episode');
    const snapshot = toPublicSnapshot(state);
    const activeRef = this.firestore.collection('liveRoom').doc('current');
    const operationRef = activeRef
      .collection('restarts')
      .doc(request.idempotencyKey);
    const oldLeaseRef = this.episodeRef(request.expectedEpisodeId)
      .collection('leases')
      .doc('simulation');
    const episodeRef = this.episodeRef(episode.id);
    const directorRef = this.suggestionDirectorRef();
    const submissionRef = this.firestore
      .collection('rootInterventionQueue')
      .doc('state');
    const oldDirectorRef = this.episodeRef(request.expectedEpisodeId)
      .collection('director')
      .doc('state');
    return this.firestore.runTransaction(async (transaction) => {
      const [
        active,
        operation,
        oldLease,
        directorSnapshot,
        oldDirectorSnapshot,
        controlSnapshot,
        submissionSnapshot,
        pendingDirectorJobs,
      ] = await Promise.all([
        transaction.get(activeRef),
        transaction.get(operationRef),
        transaction.get(oldLeaseRef),
        transaction.get(directorRef),
        transaction.get(oldDirectorRef),
        auditEntry
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('control'),
            )
          : Promise.resolve(undefined),
        transaction.get(submissionRef),
        transaction.get(
          directorRef.collection('jobs').where('state', '==', 'pending'),
        ),
      ]);
      if (auditEntry)
        this.assertControlOwner(
          simulationControlState(controlSnapshot?.data()),
        );
      if (operation.exists) {
        const existing = RestartOperationSchema.parse(operation.data());
        if (
          existing.userId !== userId ||
          existing.expectedEpisodeId !== request.expectedEpisodeId ||
          existing.text !== request.text ||
          existing.scenarioId !== request.scenarioId
        )
          throw new EpisodeRestartConflictError();
        return {
          episodeId: existing.episodeId,
          duplicate: true,
          ...(existing.setupFallback ? { setupFallback: true as const } : {}),
        };
      }
      if (liveEpisodeId(active.data(), now) !== request.expectedEpisodeId)
        throw new EpisodeRestartConflictError();
      const oldQueue = oldDirectorSnapshot.exists
        ? DirectorQueueSchema.parse(oldDirectorSnapshot.data())
        : undefined;
      const oldPending = oldQueue
        ? oldQueue.lastEnqueued - oldQueue.lastApplied
        : 0;
      if (oldPending > 100)
        throw new Error('Legacy director queue must drain before restart');
      const directorQueue = directorSnapshot.exists
        ? DirectorQueueSchema.parse(directorSnapshot.data())
        : { lastEnqueued: 0, lastApplied: 0 };
      const submissionQueue = submissionSnapshot.exists
        ? QueueStateSchema.parse(submissionSnapshot.data())
        : { lastEnqueued: 0, lastApplied: 0 };
      if (submissionQueue.lastEnqueued - submissionQueue.lastApplied > 100)
        throw new Error('Intervention queue exceeds its limit');
      if (
        pendingDirectorJobs.size !==
        directorQueue.lastEnqueued - directorQueue.lastApplied
      )
        throw new Error('Suggestion follow-through queue is inconsistent');
      const discardedRefs = Array.from(
        { length: submissionQueue.lastEnqueued - submissionQueue.lastApplied },
        (_, index) =>
          submissionRef
            .collection('discarded')
            .doc(checkpointId(submissionQueue.lastApplied + index + 1)),
      );
      const discarded = discardedRefs.length
        ? await transaction.getAll(...discardedRefs)
        : [];
      let directorSequence = directorQueue.lastEnqueued;
      for (const [index, ref] of discardedRefs.entries()) {
        if (!discarded[index]?.exists)
          transaction.create(ref, { reason: 'episode-restart', at: now });
      }
      if (discardedRefs.length)
        transaction.update(submissionRef, {
          lastApplied: submissionQueue.lastEnqueued,
        });
      for (const document of pendingDirectorJobs.docs) {
        const job = DirectorJobSchema.parse(document.data());
        transaction.update(document.ref, { state: 'done' });
        transaction.create(
          directorRef.collection('outcomes').doc(checkpointId(job.sequence)),
          {
            outcome: 'discarded',
            at: now,
          },
        );
      }
      if (oldQueue && oldPending)
        transaction.update(oldDirectorRef, {
          lastApplied: oldQueue.lastEnqueued,
        });
      if (pendingDirectorJobs.size)
        transaction.set(directorRef, {
          ...directorQueue,
          lastApplied: directorQueue.lastEnqueued,
        });
      transaction.create(operationRef, {
        ...request,
        userId,
        episodeId: episode.id,
        ...(setupFallback ? { setupFallback } : {}),
      });
      if (auditEntry)
        transaction.create(
          this.firestore.collection('adminAudit').doc(auditEntry.id),
          {
            actorId: auditEntry.actorId,
            at: auditEntry.at,
            action: 'episode-restart',
            operationId: request.idempotencyKey,
            episodeId: episode.id,
          },
        );
      transaction.set(activeRef, { episode });
      if (oldLease.exists) {
        const lease = oldLease.data() as WorkerLease;
        transaction.set(oldLeaseRef, {
          ...lease,
          workerId: null,
          expiresAt: now,
        });
      }
      transaction.create(episodeRef, {
        publicEpisode: episode,
        latestSequence: state.sequence,
        checkpointSequence: state.sequence,
        state,
        updatedAt: state.updatedAt,
      });
      transaction.create(
        episodeRef.collection('checkpoints').doc(checkpointId(0)),
        {
          version: 1,
          episodeId: episode.id,
          sequence: 0,
          capturedAt: initial.updatedAt,
          state: initial,
        },
      );
      if (event) {
        if (event.type !== 'root.intervention')
          throw new TypeError('Invalid restart intervention');
        directorSequence += 1;
        transaction.set(directorRef, {
          ...directorQueue,
          lastEnqueued: directorSequence,
          lastApplied: directorQueue.lastEnqueued,
        });
        transaction.create(
          directorRef.collection('jobs').doc(checkpointId(directorSequence)),
          {
            sequence: directorSequence,
            source: 'root',
            text: event.payload.text,
            durable: true,
            state: 'pending',
            originEpisodeId: episode.id,
            originEventId: event.eventId,
          },
        );
        transaction.create(
          episodeRef
            .collection('events')
            .doc(documentId(event.eventId, 'Event ID')),
          event,
        );
        transaction.create(
          episodeRef
            .collection('publicEvents')
            .doc(documentId(event.eventId, 'Event ID')),
          toPublicWorldEvent(event),
        );
        transaction.create(
          episodeRef.collection('checkpoints').doc(checkpointId(1)),
          {
            version: 1,
            episodeId: episode.id,
            sequence: 1,
            capturedAt: state.updatedAt,
            state,
          },
        );
        for (const agent of state.agents) {
          transaction.set(
            episodeRef
              .collection('privateAgents')
              .doc(documentId(agent.id, 'Agent ID')),
            {
              episodeId: episode.id,
              agentId: agent.id,
              sequence: 1,
              state: agent.private,
            },
          );
        }
      }
      transaction.create(
        episodeRef
          .collection('publicSnapshots')
          .doc(checkpointId(state.sequence)),
        snapshot,
      );
      return {
        episodeId: episode.id,
        duplicate: false,
        ...(setupFallback ? { setupFallback } : {}),
      };
    });
  }

  async commitEvent(
    event: WorldEvent,
    state: WorldState,
    publicSnapshot: PublicSnapshot,
    fencingToken: number,
    privateAgentStates: Readonly<Record<string, unknown>> = {},
    now = Date.now(),
    intervention?: QueuedIntervention,
    director?: {
      job?: DirectorJob;
      signal?: string;
      compoundSocial?: boolean;
      planAdvance?: boolean;
    },
  ): Promise<boolean> {
    const validEvent = WorldEventSchema.parse(event);
    const validState = WorldStateSchema.parse(state);
    const validSnapshot = PublicSnapshotSchema.parse(publicSnapshot);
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

    const publicEvent: PublicWorldEvent = PublicWorldEventSchema.parse(
      intervention
        ? {
            ...toPublicWorldEvent(validEvent),
            payload: { text: intervention.text },
          }
        : toPublicWorldEvent(validEvent),
    );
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
      (validEvent.type === 'world.context_changed' &&
        validEvent.payload.memoryVersion === 1) ||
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
      const directorRef =
        intervention || director?.job?.durable
          ? this.suggestionDirectorRef()
          : episode.collection('director').doc('state');
      const speechDirectorRef = episode.collection('director').doc('state');
      const finishAndSignal = Boolean(
        director?.job?.durable && director.signal,
      );
      const needsDirector = Boolean(
        intervention || director?.job || director?.signal,
      );
      const [
        episodeSnapshot,
        eventSnapshot,
        leaseSnapshot,
        queueSnapshot,
        entrySnapshot,
        activeSnapshot,
        directorSnapshot,
        directorJobSnapshot,
        controlSnapshot,
        speechDirectorSnapshot,
      ] = await Promise.all([
        transaction.get(episode),
        transaction.get(eventRef),
        transaction.get(leaseRef),
        intervention ? transaction.get(queueRef) : Promise.resolve(undefined),
        entryRef ? transaction.get(entryRef) : Promise.resolve(undefined),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('current'),
            )
          : Promise.resolve(undefined),
        needsDirector
          ? transaction.get(directorRef)
          : Promise.resolve(undefined),
        director?.job
          ? transaction.get(
              directorRef
                .collection('jobs')
                .doc(checkpointId(director.job.sequence)),
            )
          : Promise.resolve(undefined),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('control'),
            )
          : Promise.resolve(undefined),
        finishAndSignal
          ? transaction.get(speechDirectorRef)
          : Promise.resolve(undefined),
      ]);
      if (
        this.enforceCurrentEpisode &&
        liveEpisodeId(activeSnapshot?.data(), now) !== validEvent.episodeId
      )
        throw new Error('Episode is no longer active');
      assertLease(
        leaseSnapshot.data() as WorkerLease | undefined,
        fencingToken,
        now,
        this.enforceCurrentEpisode
          ? this.effectiveControl(controlSnapshot?.data())
          : undefined,
      );
      if (eventSnapshot.exists) {
        const storedEvent = WorldEventSchema.parse(eventSnapshot.data());
        if (!structurallyEqual(storedEvent, validEvent)) {
          throw new Error(`Conflicting event ID: ${validEvent.eventId}`);
        }
        return false;
      }
      if (intervention) {
        const discarded = await transaction.get(
          queueRef
            .collection('discarded')
            .doc(checkpointId(intervention.sequence)),
        );
        if (discarded.exists) throw new Error('Intervention was cancelled');
        const queue = QueueStateSchema.parse(queueSnapshot?.data());
        const entry = QueuedInterventionSchema.parse(entrySnapshot?.data());
        if (
          queue.lastApplied + 1 !== intervention.sequence ||
          !structurallyEqual(entry, intervention) ||
          (queue.lastAppliedAt !== undefined &&
            now < queue.lastAppliedAt + SUGGESTION_INTERVAL_MS)
        ) {
          throw new Error('Intervention queue cursor, entry or timing changed');
        }
        transaction.update(queueRef, {
          lastApplied: intervention.sequence,
          lastAppliedAt: now,
        });
      }
      if (needsDirector) {
        const queue = directorSnapshot?.exists
          ? DirectorQueueSchema.parse(directorSnapshot.data())
          : { lastEnqueued: 0, lastApplied: 0 };
        if (director?.job) {
          const job = DirectorJobSchema.parse(directorJobSnapshot?.data());
          if (
            (job.durable
              ? job.state !== 'pending'
              : queue.lastApplied + 1 !== job.sequence) ||
            !structurallyEqual(job, director.job) ||
            (job.phase === 'plan'
              ? !job.plan || job.plan.episodeId !== validEvent.episodeId
              : job.phase === 'social'
                ? validEvent.type !== 'action.applied' ||
                  (validEvent.payload.action.type !== 'SPEAK' &&
                    validEvent.payload.action.type !== 'INTERACT')
                : validEvent.type !== 'world.context_changed')
          )
            throw new Error('Director job changed');
          if (job.directInteraction && job.phase !== 'plan') {
            if (validEvent.type !== 'action.applied')
              throw new Error('Direct interaction requires an action');
            const action = validEvent.payload.action;
            const actor = validState.agents.find(
              (agent) => agent.id === validEvent.payload.agentId,
            );
            const target =
              action.type === 'INTERACT'
                ? validState.agents.find(
                    (agent) => agent.id === action.targetAgentId,
                  )
                : undefined;
            if (
              action.type !== 'INTERACT' ||
              actor?.name !== job.directInteraction.agentName ||
              target?.name !== job.directInteraction.targetName ||
              action.interaction !== job.directInteraction.interaction
            )
              throw new Error('Direct interaction does not match the job');
          }
          if (job.phase === 'plan' && job.plan) {
            const step = job.plan.steps[job.plan.nextStep];
            if (!step || director.planAdvance === undefined)
              throw new Error('Missing suggestion plan step');
            if (director.planAdvance) {
              const matches =
                step.type === 'scene'
                  ? validEvent.type === 'world.context_changed' &&
                    structurallyEqual(
                      validEvent.payload.changes ?? [validEvent.payload.change],
                      step.changes,
                    )
                  : validEvent.type === 'action.applied' &&
                    validEvent.payload.agentId === step.command.agentId &&
                    structurallyEqual(
                      validEvent.payload.action,
                      step.command.action,
                    );
              if (!matches)
                throw new Error('Event does not match suggestion plan step');
            } else if (
              step.type !== 'action' ||
              !['INTERACT', 'USE_OBJECT', 'SIT', 'SLEEP'].includes(
                step.command.action.type,
              ) ||
              validEvent.type !== 'action.applied' ||
              validEvent.payload.agentId !== step.command.agentId ||
              validEvent.payload.action.type !== 'MOVE_TO'
            ) {
              throw new Error('Invalid suggestion approach movement');
            }
            if (!director.planAdvance) {
              // Movement is recorded but the requested action remains pending.
            } else if (job.plan.nextStep + 1 < job.plan.steps.length) {
              const {
                retryAfter: _retryAfter,
                retryReason: _retryReason,
                ...rest
              } = job;
              transaction.set(
                directorRef.collection('jobs').doc(checkpointId(job.sequence)),
                {
                  ...rest,
                  plan: { ...job.plan, nextStep: job.plan.nextStep + 1 },
                  ...(validEvent.type === 'world.context_changed'
                    ? {
                        physicalConsequence: {
                          episodeId: validEvent.episodeId,
                          eventId: validEvent.eventId,
                          eventSequence: validEvent.sequence,
                          changeCount: validEvent.payload.changes?.length ?? 1,
                        },
                      }
                    : {}),
                },
              );
            } else {
              transaction.set(directorRef, {
                ...queue,
                lastApplied: queue.lastApplied + 1,
              });
              transaction.update(
                directorRef.collection('jobs').doc(checkpointId(job.sequence)),
                { state: 'done' },
              );
              transaction.create(
                directorRef
                  .collection('outcomes')
                  .doc(checkpointId(job.sequence)),
                {
                  outcome: 'applied',
                  at: now,
                  episodeId: validEvent.episodeId,
                  eventId: validEvent.eventId,
                  eventSequence: validEvent.sequence,
                },
              );
            }
          } else if (director.compoundSocial) {
            if (!job.durable || job.phase || job.source !== 'root')
              throw new Error('Invalid compound social suggestion job');
            const {
              retryAfter: _retryAfter,
              retryReason: _retryReason,
              ...pendingJob
            } = job;
            transaction.set(
              directorRef.collection('jobs').doc(checkpointId(job.sequence)),
              {
                ...pendingJob,
                phase: 'social',
                physicalConsequence: {
                  episodeId: validEvent.episodeId,
                  eventId: validEvent.eventId,
                  eventSequence: validEvent.sequence,
                  changeCount:
                    validEvent.type === 'world.context_changed'
                      ? (validEvent.payload.changes?.length ?? 1)
                      : 1,
                },
              },
            );
          } else {
            transaction.set(directorRef, {
              ...queue,
              lastApplied: job.durable ? queue.lastApplied + 1 : job.sequence,
            });
            if (job.durable)
              transaction.update(
                directorRef.collection('jobs').doc(checkpointId(job.sequence)),
                { state: 'done' },
              );
            transaction.create(
              directorRef
                .collection('outcomes')
                .doc(checkpointId(job.sequence)),
              {
                outcome: 'applied',
                at: now,
                episodeId: validEvent.episodeId,
                eventId: validEvent.eventId,
                eventSequence: validEvent.sequence,
              },
            );
          }
          if (finishAndSignal && director.signal) {
            if (
              validEvent.type !== 'action.applied' ||
              validEvent.payload.action.type !== 'SPEAK' ||
              validEvent.payload.action.text !== director.signal
            )
              throw new Error('Director signal does not match the event');
            const speechQueue = speechDirectorSnapshot?.exists
              ? DirectorQueueSchema.parse(speechDirectorSnapshot.data())
              : { lastEnqueued: 0, lastApplied: 0 };
            if (
              speechQueue.lastSignalAt === undefined ||
              now >= speechQueue.lastSignalAt + 30_000
            ) {
              const signalJob = DirectorJobSchema.parse({
                sequence: speechQueue.lastEnqueued + 1,
                source: 'speech',
                text: director.signal,
              });
              transaction.set(speechDirectorRef, {
                ...speechQueue,
                lastEnqueued: signalJob.sequence,
                lastSignalAt: now,
              });
              transaction.create(
                speechDirectorRef
                  .collection('jobs')
                  .doc(checkpointId(signalJob.sequence)),
                signalJob,
              );
            }
          }
        } else {
          const text = intervention?.text ?? director?.signal;
          if (!text) throw new Error('Director trigger is missing');
          const isSignal = intervention === undefined;
          if (intervention && queue.lastEnqueued - queue.lastApplied >= 100)
            throw new Error('Suggestion follow-through queue is full');
          if (
            !isSignal ||
            queue.lastSignalAt === undefined ||
            now >= queue.lastSignalAt + 30_000
          ) {
            const job = DirectorJobSchema.parse({
              sequence: queue.lastEnqueued + 1,
              source: isSignal ? 'speech' : 'root',
              text,
              ...(intervention
                ? {
                    durable: true,
                    state: 'pending',
                    originEpisodeId: validEvent.episodeId,
                    originEventId: validEvent.eventId,
                    queueSequence: intervention.sequence,
                  }
                : {}),
            });
            transaction.set(directorRef, {
              ...queue,
              lastEnqueued: job.sequence,
              ...(isSignal ? { lastSignalAt: now } : {}),
            });
            transaction.create(
              directorRef.collection('jobs').doc(checkpointId(job.sequence)),
              job,
            );
          }
        }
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
    audit?: { id: string; actorId: string; at: string },
  ): Promise<{ sequence: number; duplicate: boolean }> {
    const request = RootInterventionRequestSchema.parse(value);
    if (!userId || userId.length > 128) throw new TypeError('Invalid user ID');
    const auditEntry = audit
      ? z
          .object({
            id: z.uuid(),
            actorId: z.literal(userId),
            at: z.iso.datetime(),
          })
          .strict()
          .parse(audit)
      : undefined;
    const queueRef = this.firestore
      .collection('rootInterventionQueue')
      .doc('state');
    const operationRef = queueRef
      .collection('operations')
      .doc(request.idempotencyKey);
    return this.firestore.runTransaction(async (transaction) => {
      const [queueSnapshot, operationSnapshot, controlSnapshot] =
        await Promise.all([
          transaction.get(queueRef),
          transaction.get(operationRef),
          auditEntry
            ? transaction.get(
                this.firestore.collection('liveRoom').doc('control'),
              )
            : Promise.resolve(undefined),
        ]);
      if (auditEntry)
        this.assertControlOwner(
          simulationControlState(controlSnapshot?.data()),
        );
      if (operationSnapshot.exists) {
        const existing = QueuedInterventionSchema.parse(
          operationSnapshot.data(),
        );
        if (existing.userId !== userId || existing.text !== request.text) {
          throw new InterventionQueueError('conflict');
        }
        const discarded = await transaction.get(
          queueRef.collection('discarded').doc(checkpointId(existing.sequence)),
        );
        if (discarded.exists) throw new InterventionQueueError('discarded');
        return { sequence: existing.sequence, duplicate: true };
      }
      const queue = queueSnapshot.exists
        ? QueueStateSchema.parse(queueSnapshot.data())
        : { lastEnqueued: 0, lastApplied: 0 };
      const entry = writeSuggestionQueueEntry(
        transaction,
        queueRef,
        queue,
        userId,
        request,
      );
      if (auditEntry)
        transaction.create(
          this.firestore.collection('adminAudit').doc(auditEntry.id),
          {
            actorId: auditEntry.actorId,
            at: auditEntry.at,
            action: 'suggestion-submitted',
            operationId: request.idempotencyKey,
            sequence: entry.sequence,
          },
        );
      return { sequence: entry.sequence, duplicate: false };
    });
  }

  async existingRootIntervention(
    userId: string,
    value: unknown,
  ): Promise<{ sequence: number; duplicate: true } | undefined> {
    const request = RootInterventionRequestSchema.parse(value);
    if (!userId || userId.length > 128) throw new TypeError('Invalid user ID');
    const queueRef = this.firestore
      .collection('rootInterventionQueue')
      .doc('state');
    const operation = await queueRef
      .collection('operations')
      .doc(request.idempotencyKey)
      .get();
    if (!operation.exists) return undefined;
    const existing = QueuedInterventionSchema.parse(operation.data());
    if (existing.userId !== userId || existing.text !== request.text)
      throw new InterventionQueueError('conflict');
    const discarded = await queueRef
      .collection('discarded')
      .doc(checkpointId(existing.sequence))
      .get();
    if (discarded.exists) throw new InterventionQueueError('discarded');
    return { sequence: existing.sequence, duplicate: true };
  }

  async existingEpisodeRestart(
    userId: string,
    value: unknown,
  ): Promise<
    { episodeId: string; duplicate: true; setupFallback?: true } | undefined
  > {
    const request = RootEpisodeRestartRequestSchema.parse(value);
    if (!userId || userId.length > 128) throw new TypeError('Invalid user ID');
    const operation = await this.firestore
      .collection('liveRoom')
      .doc('current')
      .collection('restarts')
      .doc(request.idempotencyKey)
      .get();
    if (!operation.exists) return undefined;
    const existing = RestartOperationSchema.parse(operation.data());
    if (
      existing.userId !== userId ||
      existing.expectedEpisodeId !== request.expectedEpisodeId ||
      existing.text !== request.text ||
      existing.scenarioId !== request.scenarioId
    )
      throw new EpisodeRestartConflictError();
    return {
      episodeId: existing.episodeId,
      duplicate: true,
      ...(existing.setupFallback ? { setupFallback: true as const } : {}),
    };
  }

  async initialRestartSuggestion(episodeId: string): Promise<string | null> {
    const match = /-r-([0-9a-f-]{36})$/i.exec(episodeId);
    if (!match?.[1]) return null;
    const operation = await this.firestore
      .collection('liveRoom')
      .doc('current')
      .collection('restarts')
      .doc(match[1])
      .get();
    if (!operation.exists) throw new Error('Restart record unavailable');
    const restart = RestartOperationSchema.parse(operation.data());
    if (restart.episodeId !== episodeId)
      throw new Error('Restart record does not match episode');
    return restart.text ?? null;
  }

  async nextDirectorJob(
    episodeId: string,
    mode: 'any' | 'director' | 'social' | 'planning' | 'plan' = 'any',
    now = Date.now(),
  ): Promise<DirectorJob | undefined> {
    const global = this.suggestionDirectorRef();
    const pending = await global
      .collection('jobs')
      .where('state', '==', 'pending')
      .get();
    for (const document of pending.docs) {
      const job = DirectorJobSchema.parse(document.data());
      if (mode === 'social' && job.phase !== 'social') continue;
      if (mode === 'plan' && job.phase !== 'plan') continue;
      if (mode === 'planning' && job.phase === 'plan') continue;
      if (mode === 'director' && job.phase) continue;
      if (
        mode !== 'any' &&
        job.retryAfter !== undefined &&
        job.retryAfter > now
      )
        continue;
      return job;
    }
    if (mode === 'social' || mode === 'plan') return undefined;
    const ref = this.episodeRef(episodeId).collection('director').doc('state');
    const snapshot = await ref.get();
    if (!snapshot.exists) return undefined;
    const queue = DirectorQueueSchema.parse(snapshot.data());
    if (queue.lastApplied === queue.lastEnqueued) return undefined;
    return DirectorJobSchema.parse(
      (
        await ref
          .collection('jobs')
          .doc(checkpointId(queue.lastApplied + 1))
          .get()
      ).data(),
    );
  }

  async finishDirectorJob(
    episodeId: string,
    jobValue: DirectorJob,
    fencingToken: number,
    now: number,
    outcome:
      | 'none'
      | 'unsupported'
      | 'budget'
      | 'timeout'
      | 'provider-error'
      | 'invalid-output'
      | 'invalid-usage'
      | 'invalid-action'
      | 'unrelated'
      | 'waiting'
      | 'social'
      | 'plan'
      | 'reset-plan'
      | 'impossible',
    directInteraction?: DirectorJob['directInteraction'],
    planInput?: { plan: SuggestionPlan; worldSequence: number },
  ): Promise<void> {
    const job = DirectorJobSchema.parse(jobValue);
    const episode = this.episodeRef(episodeId);
    const ref = job.durable
      ? this.suggestionDirectorRef()
      : episode.collection('director').doc('state');
    await this.firestore.runTransaction(async (transaction) => {
      const [
        queueSnapshot,
        jobSnapshot,
        leaseSnapshot,
        activeSnapshot,
        controlSnapshot,
        episodeSnapshot,
      ] = await Promise.all([
        transaction.get(ref),
        transaction.get(ref.collection('jobs').doc(checkpointId(job.sequence))),
        transaction.get(episode.collection('leases').doc('simulation')),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('current'),
            )
          : Promise.resolve(undefined),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('control'),
            )
          : Promise.resolve(undefined),
        planInput ? transaction.get(episode) : Promise.resolve(undefined),
      ]);
      if (
        this.enforceCurrentEpisode &&
        liveEpisodeId(activeSnapshot?.data(), now) !== episodeId
      )
        throw new Error('Episode is no longer active');
      assertLease(
        leaseSnapshot.data() as WorkerLease | undefined,
        fencingToken,
        now,
        this.enforceCurrentEpisode
          ? this.effectiveControl(controlSnapshot?.data())
          : undefined,
      );
      const queue = DirectorQueueSchema.parse(queueSnapshot.data());
      if (
        (job.durable
          ? job.state !== 'pending'
          : queue.lastApplied + 1 !== job.sequence) ||
        !structurallyEqual(DirectorJobSchema.parse(jobSnapshot.data()), job)
      )
        throw new Error('Director job changed');
      if (outcome === 'plan') {
        const plan = SuggestionPlanSchema.parse(planInput?.plan);
        if (
          !job.durable ||
          job.source !== 'root' ||
          job.phase === 'plan' ||
          plan.episodeId !== episodeId ||
          plan.nextStep !== 0 ||
          (episodeSnapshot?.data()?.latestSequence ?? 0) !==
            planInput?.worldSequence
        )
          throw new Error('Suggestion plan context changed');
        const {
          retryAfter: _retryAfter,
          retryReason: _retryReason,
          directInteraction: _directInteraction,
          ...rest
        } = job;
        transaction.set(
          ref.collection('jobs').doc(checkpointId(job.sequence)),
          { ...rest, phase: 'plan', plan },
        );
        return;
      }
      if (outcome === 'reset-plan') {
        if (!job.durable || job.phase !== 'plan' || job.plan?.nextStep !== 0)
          throw new Error('Suggestion plan cannot be reset');
        const { plan: _plan, phase: _phase, ...rest } = job;
        transaction.set(
          ref.collection('jobs').doc(checkpointId(job.sequence)),
          rest,
        );
        return;
      }
      if (outcome === 'social') {
        if (
          !job.durable ||
          job.source !== 'root' ||
          (job.phase &&
            (!directInteraction ||
              job.directInteraction ||
              job.physicalConsequence))
        )
          throw new Error('Invalid social suggestion job');
        const {
          retryAfter: _retryAfter,
          retryReason: _retryReason,
          ...rest
        } = job;
        transaction.set(
          ref.collection('jobs').doc(checkpointId(job.sequence)),
          {
            ...rest,
            phase: 'social',
            ...(directInteraction ? { directInteraction } : {}),
          },
        );
        return;
      }
      if (outcome === 'waiting') {
        if (!job.durable || job.phase !== 'social')
          throw new Error('Invalid waiting suggestion job');
        const { retryReason: _retryReason, ...rest } = job;
        transaction.set(
          ref.collection('jobs').doc(checkpointId(job.sequence)),
          {
            ...rest,
            retryAfter: now + 20_000,
          },
        );
        return;
      }
      if (
        job.durable &&
        outcome !== 'none' &&
        outcome !== 'unsupported' &&
        outcome !== 'impossible'
      ) {
        transaction.update(
          ref.collection('jobs').doc(checkpointId(job.sequence)),
          { retryAfter: now + 30_000, retryReason: outcome },
        );
        return;
      }
      transaction.update(ref, {
        lastApplied: job.durable ? queue.lastApplied + 1 : job.sequence,
      });
      if (job.durable)
        transaction.update(
          ref.collection('jobs').doc(checkpointId(job.sequence)),
          {
            state: 'done',
          },
        );
      transaction.create(
        ref.collection('outcomes').doc(checkpointId(job.sequence)),
        { outcome, at: now },
      );
    });
  }

  async nextRootIntervention(
    now = Date.now(),
  ): Promise<QueuedIntervention | undefined> {
    if (!Number.isSafeInteger(now) || now < 0)
      throw new TypeError('Invalid current time');
    const queueRef = this.firestore
      .collection('rootInterventionQueue')
      .doc('state');
    await this.firestore.runTransaction(async (tx) => {
      const current = await tx.get(queueRef);
      if (!current.exists) return;
      const state = QueueStateSchema.parse(current.data());
      if (state.lastEnqueued - state.lastApplied > 100)
        throw new Error('Intervention queue exceeds its limit');
      const refs = [];
      for (
        let sequence = state.lastApplied + 1;
        sequence <= state.lastEnqueued;
        sequence++
      )
        refs.push(queueRef.collection('discarded').doc(checkpointId(sequence)));
      const cancelled = refs.length ? await tx.getAll(...refs) : [];
      let cursor = state.lastApplied;
      for (const entry of cancelled) {
        if (!entry.exists) break;
        cursor++;
      }
      if (cursor !== state.lastApplied)
        tx.update(queueRef, { lastApplied: cursor });
    });
    const snapshot = await queueRef.get();
    if (!snapshot.exists) return undefined;
    const queue = QueueStateSchema.parse(snapshot.data());
    if (queue.lastApplied === queue.lastEnqueued) return undefined;
    if (
      queue.lastAppliedAt !== undefined &&
      now < queue.lastAppliedAt + SUGGESTION_INTERVAL_MS
    )
      return undefined;
    const directorSnapshot = await this.suggestionDirectorRef().get();
    if (directorSnapshot.exists) {
      const directorQueue = DirectorQueueSchema.parse(directorSnapshot.data());
      if (directorQueue.lastEnqueued - directorQueue.lastApplied >= 100)
        return undefined;
    }
    const entry = await queueRef
      .collection('entries')
      .doc(checkpointId(queue.lastApplied + 1))
      .get();
    return QueuedInterventionSchema.parse(entry.data());
  }

  async publicSuggestionQueue(episodeId?: string) {
    const queueRef = this.firestore
      .collection('rootInterventionQueue')
      .doc('state');
    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(queueRef);
      const queue = snapshot.exists
        ? QueueStateSchema.parse(snapshot.data())
        : { lastApplied: 0, lastEnqueued: 0, lastAppliedAt: undefined };
      if (queue.lastEnqueued - queue.lastApplied > 100)
        throw new Error('Intervention queue exceeds its limit');
      const refs = [];
      for (
        let sequence = queue.lastApplied + 1;
        sequence <= queue.lastEnqueued;
        sequence += 1
      ) {
        refs.push(queueRef.collection('entries').doc(checkpointId(sequence)));
      }
      const documents = refs.length ? await transaction.getAll(...refs) : [];
      const discarded = refs.length
        ? await transaction.getAll(
            ...refs.map((ref) => queueRef.collection('discarded').doc(ref.id)),
          )
        : [];
      const entries = documents.flatMap((document, index) => {
        const entry = QueuedInterventionSchema.parse(document.data());
        if (entry.sequence !== queue.lastApplied + index + 1)
          throw new Error('Intervention queue sequence mismatch');
        return discarded[index]?.exists
          ? []
          : [{ sequence: entry.sequence, text: entry.text }];
      });
      const directorRef = this.suggestionDirectorRef();
      const [pendingJobs, recentJobs] = await Promise.all([
        transaction.get(
          directorRef.collection('jobs').where('state', '==', 'pending'),
        ),
        transaction.get(
          directorRef.collection('jobs').orderBy('sequence', 'desc').limit(100),
        ),
      ]);
      const jobs = [...pendingJobs.docs, ...recentJobs.docs]
        .map((document) => DirectorJobSchema.parse(document.data()))
        .filter(
          (job, index, all) =>
            all.findIndex((other) => other.sequence === job.sequence) ===
              index &&
            (episodeId === undefined || job.originEpisodeId === episodeId),
        )
        .slice(0, 100);
      const outcomes = jobs.length
        ? await transaction.getAll(
            ...jobs.map((job) =>
              directorRef
                .collection('outcomes')
                .doc(checkpointId(job.sequence)),
            ),
          )
        : [];
      const followThrough = jobs.map((job, index) => {
        const origin =
          job.queueSequence !== undefined
            ? { sequence: job.queueSequence, text: job.text }
            : job.legacy
              ? { legacyEpisodeId: job.originEpisodeId }
              : { initialEpisodeId: job.originEpisodeId };
        const identity = {
          ...origin,
          ...(job.physicalConsequence
            ? {
                physicalResponse: {
                  episodeId: job.physicalConsequence.episodeId,
                  eventId: job.physicalConsequence.eventId,
                  sequence: job.physicalConsequence.eventSequence,
                  changeCount: job.physicalConsequence.changeCount,
                },
              }
            : {}),
        };
        if (job.queueSequence === undefined && !job.originEpisodeId)
          throw new Error('Missing suggestion origin');
        const document = outcomes[index];
        if (!document) throw new Error('Missing outcome snapshot');
        if (document.exists) {
          if (job.state !== 'done')
            throw new Error('Pending suggestion has an outcome');
          const outcome = DirectorOutcomeSchema.parse(document.data());
          return outcome.outcome === 'applied'
            ? {
                ...identity,
                status: job.plan
                  ? ('completed' as const)
                  : ('responded' as const),
                response: {
                  episodeId: outcome.episodeId,
                  eventId: outcome.eventId,
                  sequence: outcome.eventSequence,
                },
              }
            : {
                ...identity,
                status:
                  outcome.outcome === 'impossible'
                    ? ('impossible' as const)
                    : outcome.outcome === 'discarded'
                      ? ('discarded' as const)
                      : ('unsupported' as const),
              };
        }
        if (job.state !== 'pending')
          throw new Error('Completed suggestion has no outcome');
        return {
          ...identity,
          status: job.retryReason
            ? ('retrying' as const)
            : job.directInteraction || job.phase === 'plan'
              ? ('executing' as const)
              : job.phase === 'social'
                ? ('awaiting-response' as const)
                : ('processing' as const),
          ...(job.retryReason ? { reason: job.retryReason } : {}),
          ...(job.retryAfter
            ? { retryAt: new Date(job.retryAfter).toISOString() }
            : {}),
        };
      });
      return PublicSuggestionQueueSchema.parse({
        entries,
        nextEligibleAt:
          queue.lastAppliedAt === undefined
            ? null
            : new Date(
                queue.lastAppliedAt + SUGGESTION_INTERVAL_MS,
              ).toISOString(),
        ...(followThrough.length ? { followThrough } : {}),
      });
    });
  }

  async countSuggestionContributors(): Promise<number> {
    const [operations, restarts] = await Promise.all([
      this.firestore
        .collection('rootInterventionQueue')
        .doc('state')
        .collection('operations')
        .select('userId')
        .get(),
      this.firestore
        .collection('liveRoom')
        .doc('current')
        .collection('restarts')
        .select('userId', 'text')
        .get(),
    ]);
    const contributor = z.object({ userId: z.string().min(1).max(128) });
    const restart = contributor.extend({
      text: StoredSuggestionTextSchema.optional(),
    });
    const users = new Set(
      operations.docs.map(
        (document) => contributor.parse(document.data()).userId,
      ),
    );
    for (const document of restarts.docs) {
      const operation = restart.parse(document.data());
      if (operation.text !== undefined) users.add(operation.userId);
    }
    return users.size;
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
      const [
        episodeSnapshot,
        checkpointSnapshot,
        leaseSnapshot,
        activeSnapshot,
        controlSnapshot,
      ] = await Promise.all([
        transaction.get(episode),
        transaction.get(checkpointRef),
        transaction.get(leaseRef),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('current'),
            )
          : Promise.resolve(undefined),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('control'),
            )
          : Promise.resolve(undefined),
      ]);
      if (
        this.enforceCurrentEpisode &&
        liveEpisodeId(activeSnapshot?.data(), now) !== checkpoint.episodeId
      )
        throw new Error('Episode is no longer active');
      assertLease(
        leaseSnapshot.data() as WorkerLease | undefined,
        fencingToken,
        now,
        this.enforceCurrentEpisode
          ? this.effectiveControl(controlSnapshot?.data())
          : undefined,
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

  async loadInitialCheckpoint(
    episodeId: string,
  ): Promise<WorldState | undefined> {
    const snapshot = await this.episodeRef(episodeId)
      .collection('checkpoints')
      .doc(checkpointId(0))
      .get();
    if (!snapshot.exists) return undefined;
    const data = snapshot.data();
    const state = WorldStateSchema.parse(data?.state);
    if (
      data?.version !== 1 ||
      data.episodeId !== episodeId ||
      data.sequence !== 0 ||
      typeof data.capturedAt !== 'string' ||
      !Number.isFinite(Date.parse(data.capturedAt)) ||
      state.episodeId !== episodeId ||
      state.sequence !== 0
    ) {
      throw new TypeError('Invalid initial checkpoint');
    }
    return state;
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
      const [snapshot, activeSnapshot, controlSnapshot] = await Promise.all([
        transaction.get(leaseRef),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('current'),
            )
          : Promise.resolve(undefined),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('control'),
            )
          : Promise.resolve(undefined),
      ]);
      if (
        this.enforceCurrentEpisode &&
        liveEpisodeId(activeSnapshot?.data(), now) !== episodeId
      )
        return undefined;
      const current = snapshot.data() as WorkerLease | undefined;
      const control = this.enforceCurrentEpisode
        ? this.effectiveControl(controlSnapshot?.data())
        : undefined;
      if (control && !control.running) return undefined;
      if (
        current &&
        current.workerId !== null &&
        current.expiresAt > now &&
        (!control || (current.controlRevision ?? 0) === control.revision)
      ) {
        return undefined;
      }
      const lease: WorkerLease = {
        workerId,
        fencingToken: (current?.fencingToken ?? 0) + 1,
        expiresAt: now + durationMs,
        ...(control ? { controlRevision: control.revision } : {}),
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
      const [snapshot, activeSnapshot, controlSnapshot] = await Promise.all([
        transaction.get(leaseRef),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('current'),
            )
          : Promise.resolve(undefined),
        this.enforceCurrentEpisode
          ? transaction.get(
              this.firestore.collection('liveRoom').doc('control'),
            )
          : Promise.resolve(undefined),
      ]);
      if (
        this.enforceCurrentEpisode &&
        liveEpisodeId(activeSnapshot?.data(), now) !== episodeId
      )
        return undefined;
      const current = snapshot.data() as WorkerLease | undefined;
      const control = this.enforceCurrentEpisode
        ? this.effectiveControl(controlSnapshot?.data())
        : undefined;
      if (
        !current ||
        current.workerId !== workerId ||
        current.fencingToken !== fencingToken ||
        current.expiresAt <= now ||
        (control !== undefined &&
          (!control.running ||
            (current.controlRevision ?? 0) !== control.revision))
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

  private suggestionDirectorRef() {
    return this.firestore.collection('suggestionDirector').doc('state');
  }

  private assertDuration(durationMs: number): void {
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
      throw new TypeError('Lease duration must be a positive safe integer');
    }
  }
}
