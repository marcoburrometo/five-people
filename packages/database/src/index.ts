export interface SequencedState {
  episodeId: string;
  sequence: number;
}

export interface SequencedEvent extends SequencedState {
  eventId: string;
}

export interface SimulationCheckpoint<State extends SequencedState> {
  version: 1;
  episodeId: string;
  sequence: number;
  capturedAt: string;
  state: State;
}

export interface SimulationRepository<
  State extends SequencedState,
  Event extends SequencedEvent,
> extends SimulationReader<State, Event> {
  appendEvent(event: Event): Promise<boolean>;
  saveCheckpoint(checkpoint: SimulationCheckpoint<State>): Promise<void>;
}

export interface SimulationReader<
  State extends SequencedState,
  Event extends SequencedEvent,
> {
  readEventsAfter(episodeId: string, sequence: number): Promise<Event[]>;
  loadCheckpoint(
    episodeId: string,
  ): Promise<SimulationCheckpoint<State> | undefined>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return structuredClone(value);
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
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) =>
          key === rightKeys[index] && structurallyEqual(left[key], right[key]),
      )
    );
  }
  return false;
}

function assertSequenceRecord(
  value: unknown,
  label: string,
): asserts value is SequencedState {
  if (
    !isRecord(value) ||
    typeof value.episodeId !== 'string' ||
    value.episodeId.length === 0 ||
    !Number.isSafeInteger(value.sequence) ||
    Number(value.sequence) < 0
  ) {
    throw new TypeError(`${label} must have an episode ID and valid sequence`);
  }
}

export class InMemorySimulationRepository<
  State extends SequencedState,
  Event extends SequencedEvent,
> implements SimulationRepository<State, Event>
{
  private readonly episodes = new Map<
    string,
    {
      events: Event[];
      checkpoint?: SimulationCheckpoint<State>;
    }
  >();

  async appendEvent(event: Event): Promise<boolean> {
    assertSequenceRecord(event, 'Event');
    if (
      !isRecord(event) ||
      typeof event.eventId !== 'string' ||
      event.eventId.length === 0 ||
      !Number.isSafeInteger(event.sequence) ||
      Number(event.sequence) < 1
    ) {
      throw new TypeError('Event must have an ID and positive sequence');
    }

    const episode = this.getEpisode(event.episodeId);
    const duplicate = episode.events.find(
      (stored) => stored.eventId === event.eventId,
    );
    if (duplicate) {
      if (!structurallyEqual(duplicate, event)) {
        throw new Error(`Conflicting event ID: ${event.eventId}`);
      }
      return false;
    }

    if (episode.events.some((stored) => stored.sequence === event.sequence)) {
      throw new Error(`Conflicting event sequence: ${event.sequence}`);
    }

    const latestSequence = Math.max(
      episode.events.at(-1)?.sequence ?? 0,
      episode.checkpoint?.sequence ?? 0,
    );
    if (event.sequence !== latestSequence + 1) {
      throw new Error(
        `Expected event sequence ${latestSequence + 1}, received ${event.sequence}`,
      );
    }

    episode.events.push(clone(event));
    return true;
  }

  async readEventsAfter(episodeId: string, sequence: number): Promise<Event[]> {
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new TypeError('Sequence must be a non-negative safe integer');
    }
    return this.getEpisode(episodeId)
      .events.filter((event) => event.sequence > sequence)
      .map(clone);
  }

  async saveCheckpoint(checkpoint: SimulationCheckpoint<State>): Promise<void> {
    assertSequenceRecord(checkpoint, 'Checkpoint');
    assertSequenceRecord(checkpoint.state, 'Checkpoint state');
    if (
      checkpoint.version !== 1 ||
      checkpoint.state.episodeId !== checkpoint.episodeId ||
      checkpoint.state.sequence !== checkpoint.sequence ||
      typeof checkpoint.capturedAt !== 'string' ||
      !Number.isFinite(Date.parse(checkpoint.capturedAt))
    ) {
      throw new TypeError('Checkpoint metadata does not match its state');
    }

    const episode = this.getEpisode(checkpoint.episodeId);
    if (episode.checkpoint) {
      if (checkpoint.sequence < episode.checkpoint.sequence) {
        throw new Error('Checkpoint sequence cannot move backwards');
      }
      if (
        checkpoint.sequence === episode.checkpoint.sequence &&
        !structurallyEqual(checkpoint.state, episode.checkpoint.state)
      ) {
        throw new Error('Conflicting checkpoint at the same sequence');
      }
    }
    episode.checkpoint = clone(checkpoint);
  }

  async loadCheckpoint(
    episodeId: string,
  ): Promise<SimulationCheckpoint<State> | undefined> {
    const checkpoint = this.getEpisode(episodeId).checkpoint;
    return checkpoint ? clone(checkpoint) : undefined;
  }

  private getEpisode(episodeId: string) {
    if (typeof episodeId !== 'string' || episodeId.length === 0) {
      throw new TypeError('Episode ID must be a non-empty string');
    }
    let episode = this.episodes.get(episodeId);
    if (!episode) {
      episode = { events: [] };
      this.episodes.set(episodeId, episode);
    }
    return episode;
  }
}

export async function restoreFromRepository<
  State extends SequencedState,
  Event extends SequencedEvent,
>(
  repository: SimulationReader<State, Event>,
  episodeId: string,
  initialState: State,
  replay: (state: State, events: readonly Event[]) => State,
): Promise<State> {
  assertSequenceRecord(initialState, 'Initial state');
  if (initialState.episodeId !== episodeId) {
    throw new Error('Initial state belongs to a different episode');
  }

  const checkpoint = await repository.loadCheckpoint(episodeId);
  const state = checkpoint?.state ?? initialState;
  const events = await repository.readEventsAfter(episodeId, state.sequence);
  return replay(clone(state), events);
}

export {
  CreditLedgerError,
  type CreditLedgerErrorCode,
  FirestoreCreditLedger,
  INITIAL_SPECTATOR_CREDITS,
} from './credits.ts';
export {
  type DirectorJob,
  EpisodeRestartConflictError,
  type EpisodeListing,
  type FencedSimulationRepository,
  FirestoreSimulationRepository,
  InterventionQueueError,
  initializeFirebaseAdmin,
  initializeFirebaseAdminApp,
  initializeFirebaseAdminAuth,
  type WorkerLease,
} from './firebase.ts';
export {
  CHECKOUT_LIFETIME_MS,
  FirestoreWallet,
  MODERATION_POLICY,
  SESSION_CREATION_WINDOW_MS,
  type VerifiedTopUpPayment,
  WalletConflict,
  type WalletSuggestion,
  type WalletTopUp,
  walletSuggestionId,
  walletTopUpId,
} from './wallet.ts';
