import {
  DailyBudget,
  decideAgentAction,
  validateAgentAction,
} from '@five-people/agent-engine';
import type { DecisionProvider } from '@five-people/ai-provider';
import {
  type PublicEpisode,
  type PublicSnapshot,
  RootEpisodeRestartRequestSchema,
  toPublicSnapshot,
  type WorldEvent,
  type WorldState,
} from '@five-people/contracts';
import {
  type FirestoreSimulationRepository,
  restoreFromRepository,
  type WorkerLease,
} from '@five-people/database';
import { createOfficeWorld, officeScenario } from '@five-people/scenarios';
import {
  applyRootIntervention,
  applySceneChange,
  type Clock,
  type RandomSource,
  ROOT_SUGGESTION_PREFIX,
  reduceWorld,
  replayWorldEvents,
} from '@five-people/world-engine';
import type { LiveDiagnostics } from './diagnostics.ts';
import type { DirectorProvider } from './director.ts';
import type { ReflectionProvider } from './reflections.ts';
import type { RootDiagnostics } from './root-diagnostics.ts';
import type { SuggestionAssessor } from './suggestion-assessment.ts';

const DAY_MS = 86_400_000;
// Mirrors the memory perception radius in the world engine so the
// scheduling bias only favors agents that actually recorded the speech.
const HEARING_RANGE = 5;
const RESPONSE_BIAS = 0.7;

export function episodeAt(date: Date) {
  const time = date.getTime();
  if (!Number.isFinite(time)) throw new TypeError('Invalid episode time');
  const start = Math.floor(time / DAY_MS) * DAY_MS;
  const day = new Date(start).toISOString().slice(0, 10);
  return {
    id: `episode-${day}`,
    scenarioId: officeScenario.id,
    scenario: officeScenario.title,
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + DAY_MS).toISOString(),
  };
}

export class LiveRoom {
  private readonly repository: FirestoreSimulationRepository;
  private readonly clock: Clock;
  private readonly provider: DecisionProvider;
  private readonly workerId: string;
  private lease: WorkerLease | undefined;
  private episodeId: string | undefined;
  private operation: Promise<void> = Promise.resolve();
  private readonly running = new Set<Promise<void>>();
  private readonly inFlight = new Set<string>();
  private readonly socialInFlight = new Set<number>();
  private nextAgent = 0;
  private preparing = false;
  private stopping = false;
  private readonly budget: DailyBudget;
  private readonly timeoutMs: number;
  private readonly leaseMs: number;
  private readonly diagnostics: LiveDiagnostics | undefined;
  private readonly providerKind: 'fake' | 'gemini';
  private readonly rootInterventions: boolean;
  private readonly rootDiagnostics: RootDiagnostics | undefined;
  private readonly reflectionProvider: ReflectionProvider | undefined;
  private readonly episodeRestarts: boolean;
  private readonly simulationControls: boolean;
  private readonly requireViewers: boolean;
  private readonly sharedPresence: boolean;
  private viewersPresent = false;
  private viewersSynchronized = false;
  private viewersRevision = 0;
  private pendingDepartures = 0;
  private readonly directorProvider: DirectorProvider | undefined;
  private directorInFlight = false;
  private readonly suggestionAssessor: SuggestionAssessor | undefined;
  private readonly random: RandomSource | undefined;
  private lastSpontaneousSceneSequence = -50;

  constructor(
    repository: FirestoreSimulationRepository,
    clock: Clock,
    provider: DecisionProvider,
    workerId: string,
    options?: {
      budget: DailyBudget;
      timeoutMs: number;
      kind?: 'fake' | 'gemini';
      diagnostics?: LiveDiagnostics;
      rootInterventions?: boolean;
      rootDiagnostics?: RootDiagnostics;
      reflectionProvider?: ReflectionProvider;
      episodeRestarts?: boolean;
      simulationControls?: boolean;
      requireViewers?: boolean;
      sharedPresence?: boolean;
      directorProvider?: DirectorProvider;
      suggestionAssessor?: SuggestionAssessor;
      random?: RandomSource;
    },
  ) {
    this.repository = repository;
    this.clock = clock;
    this.provider = provider;
    this.workerId = workerId;
    this.budget =
      options?.budget ??
      new DailyBudget({
        dailyLimit: 1,
        inputCostPerToken: 0,
        outputCostPerToken: 0,
        maxInputTokens: 100_000,
        maxOutputTokens: 200,
      });
    this.timeoutMs = options?.timeoutMs ?? 2000;
    this.leaseMs = Math.max(15_000, this.timeoutMs + 10_000);
    this.diagnostics = options?.diagnostics;
    this.providerKind = options?.kind ?? 'fake';
    this.rootInterventions = options?.rootInterventions === true;
    this.rootDiagnostics = options?.rootDiagnostics;
    this.reflectionProvider = options?.reflectionProvider;
    this.episodeRestarts = options?.episodeRestarts === true;
    this.simulationControls = options?.simulationControls === true;
    this.requireViewers = options?.requireViewers === true;
    this.sharedPresence = options?.sharedPresence === true;
    if (this.sharedPresence && !this.requireViewers)
      throw new TypeError('Shared presence requires viewer gating');
    this.directorProvider = options?.directorProvider;
    this.suggestionAssessor = options?.suggestionAssessor;
    this.random = options?.random;
  }

  async currentEpisode(now = this.clock.now()) {
    const episode = episodeAt(now);
    return this.episodeRestarts
      ? this.repository.currentLiveEpisode(episode, now.getTime())
      : episode;
  }

  async restartEpisode(
    userId: string,
    value: unknown,
    audit?: { id: string; actorId: string; at: string },
  ) {
    if (!this.episodeRestarts) throw new Error('Episode restart unavailable');
    const request = RootEpisodeRestartRequestSchema.parse(value);
    const now = this.clock.now();
    const day = episodeAt(now);
    const episode = {
      ...day,
      id: `${day.id}-r-${request.idempotencyKey}`,
      startsAt: now.toISOString(),
    };
    const initial = createOfficeWorld(episode.id, episode.startsAt);
    const event =
      request.text === undefined
        ? undefined
        : {
            version: 1 as const,
            episodeId: episode.id,
            eventId: `restart-${request.idempotencyKey}`,
            sequence: 1,
            occurredAt: episode.startsAt,
            type: 'root.intervention' as const,
            payload: { text: request.text },
          };
    const state = event ? applyRootIntervention(initial, event) : initial;
    return this.repository.restartLiveEpisode(
      userId,
      request,
      episode,
      initial,
      state,
      event,
      now.getTime(),
      audit,
    );
  }

  async existingEpisodeRestart(userId: string, value: unknown) {
    if (!this.episodeRestarts) throw new Error('Episode restart unavailable');
    return this.repository.existingEpisodeRestart(userId, value);
  }

  async snapshot(): Promise<{
    episode: PublicEpisode;
    snapshot: PublicSnapshot;
  }> {
    const episode = await this.currentEpisode();
    const snapshot = await this.repository.loadLatestPublicSnapshot(episode.id);
    return {
      episode,
      snapshot:
        snapshot ??
        toPublicSnapshot(createOfficeWorld(episode.id, episode.startsAt)),
    };
  }

  async events(episodeId: string, after: number, limit?: number) {
    return this.repository.readPublicEventsAfter(episodeId, after, limit);
  }

  async replay() {
    const { episode, snapshot } = await this.snapshot();
    const initial = await this.repository.loadInitialCheckpoint(episode.id);
    if (!initial && snapshot.sequence !== 0)
      throw new Error('Initial checkpoint unavailable');
    return {
      episode,
      snapshot: toPublicSnapshot(
        initial ?? createOfficeWorld(episode.id, episode.startsAt),
      ),
      throughSequence: snapshot.sequence,
    };
  }

  async simulationControl() {
    if (!this.simulationControls)
      throw new Error('Simulation control unavailable');
    const state = await this.repository.simulationControl();
    return {
      ...state,
      waitingForViewers:
        this.requireViewers &&
        (this.sharedPresence
          ? !(await this.repository.sharedViewersPresent())
          : !this.viewersPresent || !this.viewersSynchronized),
    };
  }

  async setViewersPresent(present: boolean) {
    if (!this.requireViewers) throw new Error('Viewer gating unavailable');
    if (this.viewersPresent !== present) {
      this.viewersPresent = present;
      this.viewersRevision += 1;
      this.viewersSynchronized = false;
      if (!present) {
        this.pendingDepartures += 1;
        this.lease = undefined;
      }
    }
    return this.exclusive(() => this.synchronizeViewers());
  }

  private async synchronizeViewers() {
    if (this.viewersSynchronized) return;
    if (this.sharedPresence) {
      this.pendingDepartures = 0;
      this.viewersSynchronized = true;
      return;
    }
    const departures = this.pendingDepartures;
    if (departures > 0) {
      await this.repository.setViewersPresent(false, true);
      this.pendingDepartures -= departures;
    }
    const revision = this.viewersRevision;
    await this.repository.setViewersPresent(this.viewersPresent);
    if (revision === this.viewersRevision && this.pendingDepartures === 0)
      this.viewersSynchronized = true;
  }

  async setSimulationRunning(running: boolean) {
    if (!this.simulationControls)
      throw new Error('Simulation control unavailable');
    return this.exclusive(async () => {
      const state = await this.repository.setSimulationRunning(running);
      if (!state.running) this.lease = undefined;
      return state;
    });
  }

  private async exclusive<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.operation;
    let unlock = () => {};
    this.operation = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    await previous;
    try {
      return await run();
    } finally {
      unlock();
    }
  }

  tick(): Promise<void> {
    if (this.stopping || this.preparing) return Promise.resolve();
    this.preparing = true;
    const task = this.runTick();
    this.running.add(task);
    void task.then(
      () => this.running.delete(task),
      () => this.running.delete(task),
    );
    return task;
  }

  private pickAgentForSuggestion(
    world: WorldState,
    suggestion: string,
  ): WorldState['agents'][number] | undefined {
    const normalized = suggestion.normalize('NFKC').toLowerCase();
    return world.agents.find((agent) => {
      const names = [agent.name, ...agent.name.toLowerCase().split(/\s+/)]
        .filter((name) => name.trim().length > 1)
        .map((name) => name.normalize('NFKC').toLowerCase());
      return names.some((name) => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(
          `(?:^|[^\\p{L}\\p{N}_])${escaped}(?:[^\\p{L}\\p{N}_]|$)`,
          'iu',
        ).test(normalized);
      });
    });
  }

  private pickAgent(
    world: WorldState,
  ): WorldState['agents'][number] | undefined {
    const agents = world.agents;
    if (agents.length === 0) return undefined;
    if (!this.random) {
      const selected = agents[this.nextAgent % agents.length];
      this.nextAgent += 1;
      return selected;
    }
    const random = this.random;
    const draw = (size: number) => {
      const value = random.next();
      const index = Math.floor((Number.isFinite(value) ? value : 0) * size);
      return Math.min(Math.max(index, 0), size - 1);
    };
    const speakers = agents.filter((agent) => agent.status === 'speaking');
    const hearers = agents.filter(
      (agent) =>
        agent.status !== 'speaking' &&
        speakers.some(
          (speaker) =>
            Math.abs(speaker.position.x - agent.position.x) +
              Math.abs(speaker.position.y - agent.position.y) <=
            HEARING_RANGE,
        ),
    );
    const pool =
      hearers.length > 0 && random.next() < RESPONSE_BIAS ? hearers : agents;
    return pool[draw(pool.length)];
  }

  private async runTick(): Promise<void> {
    let agentId: string | undefined;
    let socialSequence: number | undefined;
    try {
      const prepared = await this.exclusive(async () => {
        if (this.requireViewers) {
          await this.synchronizeViewers();
          if (!this.viewersPresent || !this.viewersSynchronized) return;
        }
        const viewerRevision = this.viewersRevision;
        if (
          this.simulationControls &&
          !(await this.repository.simulationControl()).running
        ) {
          this.lease = undefined;
          return;
        }
        const now = this.clock.now();
        const episode = await this.currentEpisode(now);
        if (this.episodeId !== episode.id) {
          await this.release();
          this.episodeId = episode.id;
          this.nextAgent = 0;
        }
        this.lease = this.lease
          ? await this.repository.renewWorkerLease(
              episode.id,
              this.workerId,
              this.lease.fencingToken,
              this.leaseMs,
              now.getTime(),
            )
          : await this.repository.acquireWorkerLease(
              episode.id,
              this.workerId,
              this.leaseMs,
              now.getTime(),
            );
        this.diagnostics?.lease(Boolean(this.lease));
        if (viewerRevision !== this.viewersRevision) {
          this.lease = undefined;
          return;
        }
        if (!this.lease) return;
        const lease = this.lease;

        const initial = createOfficeWorld(episode.id, episode.startsAt);
        const world = await restoreFromRepository<WorldState, WorldEvent>(
          this.repository,
          episode.id,
          initial,
          replayWorldEvents,
        );
        if (this.lease !== lease) return;
        if (world.sequence === 0) {
          await this.repository.saveCheckpoint(
            {
              version: 1,
              episodeId: episode.id,
              sequence: 0,
              capturedAt: initial.updatedAt,
              state: initial,
            },
            lease.fencingToken,
            this.clock.now().getTime(),
          );
        }
        const intervention = this.rootInterventions
          ? await this.repository.nextRootIntervention(
              this.clock.now().getTime(),
            )
          : undefined;
        if (intervention) {
          const current = this.clock.now();
          if ((await this.currentEpisode(current)).id !== episode.id) return;
          if (this.lease !== lease) return;
          const event = {
            version: 1 as const,
            episodeId: episode.id,
            eventId: `root-${intervention.sequence}`,
            sequence: world.sequence + 1,
            occurredAt: current.toISOString(),
            type: 'root.intervention' as const,
            payload: { text: intervention.text },
          };
          const state = applyRootIntervention(world, event);
          await this.repository.commitEvent(
            event,
            state,
            toPublicSnapshot(state),
            lease.fencingToken,
            {},
            current.getTime(),
            intervention,
          );
          this.rootDiagnostics?.record({
            kind: 'intervention-committed',
            queueSequence: intervention.sequence,
            episodeId: episode.id,
            worldSequence: event.sequence,
          });
          return;
        }
        const nextJob =
          this.rootInterventions && this.suggestionAssessor
            ? await this.repository.nextDirectorJob(
                episode.id,
                'social',
                now.getTime(),
              )
            : undefined;
        const socialJob =
          nextJob?.durable &&
          nextJob.phase === 'social' &&
          !this.socialInFlight.has(nextJob.sequence)
            ? nextJob
            : undefined;
        const selected = socialJob
          ? (this.pickAgentForSuggestion(world, socialJob.text) ??
            this.pickAgent(world))
          : this.pickAgent(world);
        if (!selected || this.inFlight.has(selected.id)) return;
        if (socialJob) {
          socialSequence = socialJob.sequence;
          this.socialInFlight.add(socialJob.sequence);
        }
        agentId = selected.id;
        this.inFlight.add(agentId);
        return {
          episode,
          world,
          agentId,
          fencingToken: lease.fencingToken,
          socialJob,
        };
      }).finally(() => {
        this.preparing = false;
        this.startDirector();
      });
      if (!prepared) return;
      const { episode, world, fencingToken, socialJob } = prepared;
      const selectedId = prepared.agentId;
      if (
        this.lease?.fencingToken !== fencingToken ||
        this.stopping ||
        (this.requireViewers &&
          (!this.viewersPresent || !this.viewersSynchronized))
      )
        return;
      const perceivedWorld = socialJob
        ? this.withSuggestion(world, selectedId, socialJob.text)
        : world;
      let decision = await decideAgentAction(perceivedWorld, selectedId, {
        clock: this.clock,
        provider: this.provider,
        budget: this.budget,
        timeoutMs: this.timeoutMs,
        includeRootInterventions: this.rootInterventions,
        onDecisionTrace: (trace) =>
          this.rootDiagnostics?.record({
            ...trace,
            episodeId: episode.id,
            worldSequence: world.sequence,
            provider: this.providerKind,
          }),
      });
      if (
        this.stopping ||
        this.lease?.fencingToken !== fencingToken ||
        (this.requireViewers &&
          (!this.viewersPresent || !this.viewersSynchronized)) ||
        (this.simulationControls &&
          !(await this.repository.simulationControl()).running)
      )
        return;
      const assessedSpeech =
        socialJob &&
        decision.reason === 'accepted' &&
        decision.action.type === 'SPEAK'
          ? decision.action.text
          : undefined;
      const socialAssessment =
        socialJob && assessedSpeech
          ? await this.suggestionAssessor?.(
              socialJob,
              toPublicSnapshot(world),
              { type: 'speech', agentId: selectedId, text: assessedSpeech },
              (inputTokens, outputTokens) =>
                this.recordAssessmentUsage(inputTokens, outputTokens),
            )
          : undefined;
      let reflection: Awaited<ReturnType<ReflectionProvider>>;
      if (this.reflectionProvider && decision.action.type !== 'WHISPER') {
        const candidate = reduceWorld(
          world,
          { agentId: selectedId, action: decision.action },
          this.clock.now(),
          undefined,
          true,
          true,
        );
        if (candidate.ok) {
          const recent = await this.repository.readPublicEventsAfter(
            episode.id,
            Math.max(0, candidate.event.sequence - 11),
            10,
          );
          const actor = candidate.state.agents.find(
            (agent) => agent.id === selectedId,
          );
          if (!actor?.dynamics)
            throw new Error('Decision dynamics are missing');
          reflection = await this.reflectionProvider(
            recent.filter((event) => event.sequence <= world.sequence),
            {
              valence: actor.dynamics.mood.valence,
              arousal: actor.dynamics.mood.arousal,
              rest: actor.dynamics.needs.rest,
              connection: actor.dynamics.needs.connection,
            },
            (inputTokens, outputTokens) =>
              this.rootDiagnostics?.record({
                kind: 'provider-usage',
                purpose: 'reflection',
                episodeId: episode.id,
                worldSequence: world.sequence,
                agentId: selectedId,
                provider: this.providerKind,
                inputTokens,
                outputTokens,
                estimatedCost:
                  inputTokens * this.budget.options.inputCostPerToken +
                  outputTokens * this.budget.options.outputCostPerToken,
              }),
            world.environment,
            selectedId,
          );
        }
      }
      await this.exclusive(async () => {
        const viewerRevision = this.viewersRevision;
        if (
          this.episodeId !== episode.id ||
          (await this.currentEpisode()).id !== episode.id ||
          this.lease?.fencingToken !== fencingToken
        )
          return;
        const renewed = await this.repository.renewWorkerLease(
          episode.id,
          this.workerId,
          fencingToken,
          this.leaseMs,
          this.clock.now().getTime(),
        );
        if (viewerRevision !== this.viewersRevision) return;
        if (!renewed) {
          this.lease = undefined;
          this.diagnostics?.lease(false);
          return;
        }
        this.lease = renewed;
        const current = await restoreFromRepository<WorldState, WorldEvent>(
          this.repository,
          episode.id,
          createOfficeWorld(episode.id, episode.startsAt),
          replayWorldEvents,
        );
        const now = this.clock.now();
        if ((await this.currentEpisode(now)).id !== episode.id) return;
        if (
          world.sequence !== current.sequence ||
          JSON.stringify(world.environment) !==
            JSON.stringify(current.environment)
        )
          reflection = undefined;
        if (decision.reason === 'accepted') {
          const canSignalSpontaneously =
            world.sequence - this.lastSpontaneousSceneSequence >= 50;
          let sceneSignal: true | undefined;
          if (
            decision.sceneSignal &&
            canSignalSpontaneously &&
            (!this.random || this.random.next() < 0.08)
          ) {
            sceneSignal = true;
            this.lastSpontaneousSceneSequence = world.sequence;
          }
          decision = validateAgentAction(
            socialJob
              ? this.withSuggestion(current, selectedId, socialJob.text)
              : current,
            selectedId,
            decision.action,
            now,
          );
          if (decision.reason === 'accepted' && sceneSignal)
            decision.sceneSignal = sceneSignal;
          if (decision.reason !== 'accepted') reflection = undefined;
        }
        this.rootDiagnostics?.record({
          kind: 'decision-finished',
          episodeId: episode.id,
          worldSequence: current.sequence,
          agentId: selectedId,
          provider: this.providerKind,
          reason: decision.reason,
          ...(decision.detail ? { detail: decision.detail } : {}),
          actionType: decision.action.type,
        });
        if (decision.reason !== 'accepted') {
          if (this.diagnostics)
            this.diagnostics.fallback(
              decision.reason,
              decision.detail,
              decision.invalidOutput,
            );
          else console.error(`Agent decision fallback: ${decision.reason}`);
        }
        const result = reduceWorld(
          current,
          { agentId: selectedId, action: decision.action },
          now,
          undefined,
          true,
          true,
        );
        if (!result.ok) throw new Error('Unable to apply agent decision');
        const { event, state } = result;
        if (reflection) {
          const update = event.payload.characterUpdates?.find(
            (item) => item.agentId === selectedId,
          );
          const actor = state.agents.find((agent) => agent.id === selectedId);
          if (!update || !actor?.dynamics)
            throw new Error('Decision dynamics are missing');
          const moods = {
            calm: { valence: 0, arousal: 20 },
            alert: { valence: 0, arousal: 55 },
            tense: { valence: -30, arousal: 55 },
            anxious: { valence: -45, arousal: 65 },
            low: { valence: -30, arousal: 20 },
            sad: { valence: -65, arousal: 20 },
            distressed: { valence: -65, arousal: 70 },
            positive: { valence: 30, arousal: 20 },
            hopeful: { valence: 15, arousal: 30 },
            excited: { valence: 45, arousal: 65 },
            joyful: { valence: 65, arousal: 65 },
          } as const;
          update.dynamics.reflection = {
            text: reflection.text,
            basedOnSequence: event.sequence,
          };
          update.dynamics.mood = { ...moods[reflection.mood] };
          actor.dynamics = structuredClone(update.dynamics);
        }
        if (viewerRevision !== this.viewersRevision) return;
        const responded =
          socialJob !== undefined &&
          socialAssessment === 'related' &&
          decision.reason === 'accepted' &&
          event.payload.action.type === 'SPEAK' &&
          event.payload.action.text === assessedSpeech;
        await this.repository.commitEvent(
          event,
          state,
          toPublicSnapshot(state),
          renewed.fencingToken,
          {},
          this.clock.now().getTime(),
          undefined,
          responded && socialJob && event.payload.action.type === 'SPEAK'
            ? {
                job: socialJob,
                ...(decision.sceneSignal
                  ? { signal: event.payload.action.text }
                  : {}),
              }
            : decision.sceneSignal && event.payload.action.type === 'SPEAK'
              ? { signal: event.payload.action.text }
              : undefined,
        );
        if (socialJob && !responded) {
          await this.repository.finishDirectorJob(
            episode.id,
            socialJob,
            renewed.fencingToken,
            this.clock.now().getTime(),
            assessedSpeech && socialAssessment !== 'related'
              ? socialAssessment === 'unrelated'
                ? 'unrelated'
                : 'provider-error'
              : 'waiting',
          );
        }
        this.rootDiagnostics?.record({
          kind: 'action-committed',
          episodeId: episode.id,
          worldSequence: event.sequence,
          agentId: event.payload.agentId,
          actionType: event.payload.action.type,
        });
        if (decision.reason === 'accepted') {
          this.diagnostics?.accepted(
            this.providerKind,
            episode.id,
            event.sequence,
          );
        }
        if (viewerRevision !== this.viewersRevision) return;
        await this.repository.saveCheckpoint(
          {
            version: 1,
            episodeId: episode.id,
            sequence: state.sequence,
            capturedAt: state.updatedAt,
            state,
          },
          renewed.fencingToken,
          this.clock.now().getTime(),
        );
      });
    } catch (error) {
      this.rootDiagnostics?.record({ kind: 'worker-error' });
      throw error;
    } finally {
      if (agentId) this.inFlight.delete(agentId);
      if (socialSequence !== undefined)
        this.socialInFlight.delete(socialSequence);
      this.startDirector();
    }
  }

  private startDirector() {
    if (
      !this.rootInterventions ||
      !this.directorProvider ||
      this.directorInFlight ||
      this.stopping
    )
      return;
    this.directorInFlight = true;
    const task = this.runDirector();
    this.running.add(task);
    void task.then(
      () => {
        this.running.delete(task);
        this.directorInFlight = false;
      },
      () => {
        this.running.delete(task);
        this.directorInFlight = false;
        this.rootDiagnostics?.record({
          kind: 'director-finished',
          reason: 'provider-error',
        });
        console.error('Director processing failed.');
      },
    );
  }

  private async runDirector(): Promise<void> {
    const prepared = await this.exclusive(async () => {
      if (!this.episodeId || !this.lease) return;
      const lease = this.lease;
      const viewerRevision = this.viewersRevision;
      if (
        this.requireViewers &&
        (!this.viewersPresent || !this.viewersSynchronized)
      )
        return;
      if (
        this.simulationControls &&
        !(await this.repository.simulationControl()).running
      )
        return;
      const now = this.clock.now();
      const episode = await this.currentEpisode(now);
      if (episode.id !== this.episodeId) return;
      const job = await this.repository.nextDirectorJob(
        episode.id,
        'director',
        now.getTime(),
      );
      if (
        !job ||
        job.phase === 'social' ||
        (job.retryAfter !== undefined && now.getTime() < job.retryAfter)
      )
        return;
      const world = await restoreFromRepository<WorldState, WorldEvent>(
        this.repository,
        episode.id,
        createOfficeWorld(episode.id, episode.startsAt),
        replayWorldEvents,
      );
      if (viewerRevision !== this.viewersRevision || this.lease !== lease)
        return;
      return {
        episode,
        job,
        snapshot: toPublicSnapshot(world),
        fencingToken: lease.fencingToken,
      };
    });
    if (!prepared || !this.directorProvider) return;
    const result = await this.directorProvider(
      prepared.job,
      prepared.snapshot,
      (inputTokens, outputTokens) => {
        this.rootDiagnostics?.record({
          kind: 'provider-usage',
          purpose: 'director',
          provider: this.providerKind,
          episodeId: prepared.episode.id,
          worldSequence: prepared.snapshot.sequence,
          inputTokens,
          outputTokens,
          estimatedCost:
            inputTokens * this.budget.options.inputCostPerToken +
            outputTokens * this.budget.options.outputCostPerToken,
        });
      },
    );
    const assessment =
      result.outcome === 'change' && prepared.job.durable
        ? await this.suggestionAssessor?.(
            prepared.job,
            prepared.snapshot,
            { type: 'scene', change: result.change },
            (inputTokens, outputTokens) =>
              this.recordAssessmentUsage(inputTokens, outputTokens),
          )
        : undefined;
    await this.exclusive(async () => {
      const viewerRevision = this.viewersRevision;
      const now = this.clock.now();
      if (
        this.episodeId !== prepared.episode.id ||
        (await this.currentEpisode(now)).id !== prepared.episode.id ||
        this.lease?.fencingToken !== prepared.fencingToken
      )
        return;
      const lease = await this.repository.renewWorkerLease(
        prepared.episode.id,
        this.workerId,
        prepared.fencingToken,
        this.leaseMs,
        now.getTime(),
      );
      if (viewerRevision !== this.viewersRevision) return;
      if (!lease) {
        this.lease = undefined;
        return;
      }
      this.lease = lease;
      if (result.outcome === 'social') {
        await this.repository.finishDirectorJob(
          prepared.episode.id,
          prepared.job,
          lease.fencingToken,
          now.getTime(),
          prepared.job.durable && prepared.job.source === 'root'
            ? 'social'
            : 'none',
        );
        return;
      }
      if (result.outcome === 'change-and-social') {
        const current = await restoreFromRepository<WorldState, WorldEvent>(
          this.repository,
          prepared.episode.id,
          createOfficeWorld(prepared.episode.id, prepared.episode.startsAt),
          replayWorldEvents,
        );
        let state = current;
        for (const [index, change] of result.changes.entries()) {
          let changed: ReturnType<typeof applySceneChange>;
          try {
            changed = applySceneChange(
              state,
              change,
              now,
              prepared.job.durable
                ? `director-suggestion-${prepared.job.sequence}-${index + 1}`
                : `director-${prepared.job.sequence}-${index + 1}`,
            );
          } catch {
            await this.repository.finishDirectorJob(
              prepared.episode.id,
              prepared.job,
              lease.fencingToken,
              now.getTime(),
              'invalid-action',
            );
            return;
          }
          await this.repository.commitEvent(
            changed.event,
            changed.state,
            toPublicSnapshot(changed.state),
            lease.fencingToken,
            {},
            now.getTime(),
            undefined,
            index === result.changes.length - 1
              ? { job: prepared.job, compoundSocial: true }
              : undefined,
          );
          state = changed.state;
        }
        this.rootDiagnostics?.record({
          kind: 'director-finished',
          reason: 'accepted',
          episodeId: prepared.episode.id,
          worldSequence: state.sequence,
        });
        return;
      }
      if (result.outcome === 'change-multiple') {
        const current = await restoreFromRepository<WorldState, WorldEvent>(
          this.repository,
          prepared.episode.id,
          createOfficeWorld(prepared.episode.id, prepared.episode.startsAt),
          replayWorldEvents,
        );
        let state = current;
        for (const [index, change] of result.changes.entries()) {
          let changed: ReturnType<typeof applySceneChange>;
          try {
            changed = applySceneChange(
              state,
              change,
              now,
              prepared.job.durable
                ? `director-suggestion-${prepared.job.sequence}-${index + 1}`
                : `director-${prepared.job.sequence}-${index + 1}`,
            );
          } catch {
            await this.repository.finishDirectorJob(
              prepared.episode.id,
              prepared.job,
              lease.fencingToken,
              now.getTime(),
              'invalid-action',
            );
            return;
          }
          await this.repository.commitEvent(
            changed.event,
            changed.state,
            toPublicSnapshot(changed.state),
            lease.fencingToken,
            {},
            now.getTime(),
            undefined,
            index === result.changes.length - 1
              ? { job: prepared.job }
              : undefined,
          );
          state = changed.state;
        }
        this.rootDiagnostics?.record({
          kind: 'director-finished',
          reason: 'accepted',
          episodeId: prepared.episode.id,
          worldSequence: state.sequence,
        });
        return;
      }
      let outcome:
        | 'none'
        | 'unsupported'
        | 'budget'
        | 'timeout'
        | 'provider-error'
        | 'invalid-output'
        | 'invalid-usage'
        | 'invalid-action';
      if (result.outcome === 'change') {
        if (prepared.job.durable && assessment !== 'related') {
          await this.repository.finishDirectorJob(
            prepared.episode.id,
            prepared.job,
            lease.fencingToken,
            now.getTime(),
            assessment === 'unrelated' ? 'unrelated' : 'provider-error',
          );
          this.rootDiagnostics?.record({
            kind: 'director-finished',
            reason: 'provider-error',
            detail:
              assessment === 'unrelated'
                ? 'Suggestion response was not relevant; retrying'
                : 'Suggestion assessment unavailable; retrying',
          });
          return;
        }
        const current = await restoreFromRepository<WorldState, WorldEvent>(
          this.repository,
          prepared.episode.id,
          createOfficeWorld(prepared.episode.id, prepared.episode.startsAt),
          replayWorldEvents,
        );
        let changed: ReturnType<typeof applySceneChange>;
        try {
          if (
            JSON.stringify({
              environment: current.environment,
              objects: current.objects,
            }) !==
            JSON.stringify({
              environment: prepared.snapshot.environment,
              objects: prepared.snapshot.objects,
            })
          )
            throw new Error('Director context changed');
          const change =
            result.change.type === 'add-object'
              ? {
                  ...result.change,
                  object: {
                    ...result.change.object,
                    id: prepared.job.durable
                      ? `context-suggestion-${prepared.job.sequence}`
                      : `context-object-${prepared.job.sequence}`,
                  },
                }
              : result.change;
          changed = applySceneChange(
            current,
            change,
            now,
            prepared.job.durable
              ? `director-suggestion-${prepared.job.sequence}`
              : `director-${prepared.job.sequence}`,
          );
        } catch {
          if (viewerRevision !== this.viewersRevision) return;
          outcome = 'invalid-action';
          if (prepared.job.durable) {
            await this.repository.finishDirectorJob(
              prepared.episode.id,
              prepared.job,
              lease.fencingToken,
              now.getTime(),
              outcome,
            );
            this.rootDiagnostics?.record({
              kind: 'director-finished',
              reason: outcome,
              detail: 'Suggestion will be retried',
            });
            return;
          }
          await this.repository.finishDirectorJob(
            prepared.episode.id,
            prepared.job,
            lease.fencingToken,
            now.getTime(),
            outcome,
          );
          this.rootDiagnostics?.record({
            kind: 'director-finished',
            reason: outcome,
          });
          return;
        }
        if (viewerRevision !== this.viewersRevision) return;
        await this.repository.commitEvent(
          changed.event,
          changed.state,
          toPublicSnapshot(changed.state),
          lease.fencingToken,
          {},
          now.getTime(),
          undefined,
          { job: prepared.job },
        );
        this.rootDiagnostics?.record({
          kind: 'director-finished',
          reason: 'accepted',
          episodeId: prepared.episode.id,
          worldSequence: changed.event.sequence,
        });
        return;
      }
      outcome = result.outcome === 'error' ? result.reason : result.outcome;
      if (viewerRevision !== this.viewersRevision) return;
      if (prepared.job.durable && result.outcome === 'error') {
        await this.repository.finishDirectorJob(
          prepared.episode.id,
          prepared.job,
          lease.fencingToken,
          now.getTime(),
          result.reason,
        );
        this.rootDiagnostics?.record({
          kind: 'director-finished',
          reason: result.reason,
          detail: 'Suggestion will be retried',
        });
        return;
      }
      await this.repository.finishDirectorJob(
        prepared.episode.id,
        prepared.job,
        lease.fencingToken,
        now.getTime(),
        outcome,
      );
      this.rootDiagnostics?.record({
        kind: 'director-finished',
        reason: outcome === 'none' ? 'unsupported' : outcome,
        ...(outcome === 'none' ? { detail: 'No world change proposed' } : {}),
      });
    });
  }

  private withSuggestion(world: WorldState, agentId: string, text: string) {
    const perceived = structuredClone(world);
    const agent = perceived.agents.find((item) => item.id === agentId);
    if (!agent) throw new Error('Suggestion recipient is missing');
    agent.private.memories = [
      ...agent.private.memories,
      {
        recordedAt: world.updatedAt,
        content: `${ROOT_SUGGESTION_PREFIX}${text}`,
      },
    ].slice(-100);
    return perceived;
  }

  private recordAssessmentUsage(inputTokens: number, outputTokens: number) {
    this.rootDiagnostics?.record({
      kind: 'provider-usage',
      purpose: 'suggestion-assessment',
      provider: this.providerKind,
      inputTokens,
      outputTokens,
      estimatedCost:
        inputTokens * this.budget.options.inputCostPerToken +
        outputTokens * this.budget.options.outputCostPerToken,
    });
  }

  async release() {
    if (this.lease && this.episodeId) {
      await this.repository.releaseWorkerLease(
        this.episodeId,
        this.workerId,
        this.lease.fencingToken,
        this.clock.now().getTime(),
      );
    }
    this.lease = undefined;
  }

  async stop() {
    this.stopping = true;
    await Promise.allSettled([...this.running]);
    await this.exclusive(() => this.release());
  }
}
