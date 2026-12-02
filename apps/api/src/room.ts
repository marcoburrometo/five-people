import { DailyBudget, stepWithAgent } from '@five-people/agent-engine';
import type { DecisionProvider } from '@five-people/ai-provider';
import {
  type PublicSnapshot,
  toPublicSnapshot,
  toPublicWorldEvent,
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
  type Clock,
  createSeededRandom,
  createSimulationState,
  replayWorldEvents,
} from '@five-people/world-engine';
import type { LiveDiagnostics } from './diagnostics.ts';
import type { ReflectionProvider } from './reflections.ts';
import type { RootDiagnostics } from './root-diagnostics.ts';

const DAY_MS = 86_400_000;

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
  private busy = false;
  private readonly budget: DailyBudget;
  private readonly timeoutMs: number;
  private readonly leaseMs: number;
  private readonly diagnostics: LiveDiagnostics | undefined;
  private readonly providerKind: 'fake' | 'gemini';
  private readonly rootInterventions: boolean;
  private readonly rootDiagnostics: RootDiagnostics | undefined;
  private readonly reflectionProvider: ReflectionProvider | undefined;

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
  }

  async snapshot(): Promise<{
    episode: ReturnType<typeof episodeAt>;
    snapshot: PublicSnapshot;
  }> {
    const episode = episodeAt(this.clock.now());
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

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = this.clock.now();
      const episode = episodeAt(now);
      if (this.episodeId !== episode.id) {
        await this.release();
        this.episodeId = episode.id;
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
      if (!this.lease) return;

      const initial = createOfficeWorld(episode.id, episode.startsAt);
      const world = await restoreFromRepository<WorldState, WorldEvent>(
        this.repository,
        episode.id,
        initial,
        replayWorldEvents,
      );
      if (world.sequence === 0) {
        await this.repository.saveCheckpoint(
          {
            version: 1,
            episodeId: episode.id,
            sequence: 0,
            capturedAt: initial.updatedAt,
            state: initial,
          },
          this.lease.fencingToken,
          this.clock.now().getTime(),
        );
      }
      const intervention = this.rootInterventions
        ? await this.repository.nextRootIntervention()
        : undefined;
      if (intervention) {
        const now = this.clock.now();
        if (episodeAt(now).id !== episode.id) return;
        const event = {
          version: 1 as const,
          episodeId: episode.id,
          eventId: `root-${intervention.sequence}`,
          sequence: world.sequence + 1,
          occurredAt: now.toISOString(),
          type: 'root.intervention' as const,
          payload: { text: intervention.text },
        };
        const state = applyRootIntervention(world, event);
        await this.repository.commitEvent(
          event,
          state,
          toPublicSnapshot(state),
          this.lease.fencingToken,
          {},
          now.getTime(),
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
      const { step, decision } = await stepWithAgent(
        createSimulationState(world),
        {
          clock: this.clock,
          random: createSeededRandom(
            Math.floor(Date.parse(episode.startsAt) / DAY_MS) + world.sequence,
          ),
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
        },
      );
      if (decision && decision.reason !== 'accepted') {
        if (this.diagnostics)
          this.diagnostics.fallback(decision.reason, decision.detail);
        else console.error(`Agent decision fallback: ${decision.reason}`);
      }
      if (!step.result?.ok || episodeAt(this.clock.now()).id !== episode.id) {
        this.rootDiagnostics?.record({
          kind: 'decision-unavailable',
          episodeId: episode.id,
          worldSequence: world.sequence,
        });
        return;
      }
      const { event, state } = step.result;
      if (this.reflectionProvider && event.payload.action.type !== 'WHISPER') {
        const renewed = await this.repository.renewWorkerLease(
          episode.id,
          this.workerId,
          this.lease.fencingToken,
          this.leaseMs,
          this.clock.now().getTime(),
        );
        if (!renewed) {
          this.lease = undefined;
          this.diagnostics?.lease(false);
          return;
        }
        this.lease = renewed;
        const recent = await this.repository.readPublicEventsAfter(
          episode.id,
          Math.max(0, event.sequence - 11),
          10,
        );
        const actor = state.agents.find(
          (agent) => agent.id === event.payload.agentId,
        );
        if (!actor) throw new Error('Decision actor is missing');
        if (!actor.dynamics) throw new Error('Decision dynamics are missing');
        const reflection = await this.reflectionProvider(
          [...recent, toPublicWorldEvent(event)],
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
              worldSequence: event.sequence,
              agentId: actor.id,
              provider: this.providerKind,
              inputTokens,
              outputTokens,
              estimatedCost:
                inputTokens * this.budget.options.inputCostPerToken +
                outputTokens * this.budget.options.outputCostPerToken,
            }),
        );
        if (episodeAt(this.clock.now()).id !== episode.id) return;
        if (reflection) {
          const update = event.payload.characterUpdates?.find(
            (item) => item.agentId === actor.id,
          );
          if (!update || !actor.dynamics)
            throw new Error('Decision dynamics are missing');
          const moods = {
            calm: { valence: 0, arousal: 20 },
            alert: { valence: 0, arousal: 55 },
            tense: { valence: -30, arousal: 55 },
            low: { valence: -30, arousal: 20 },
            positive: { valence: 30, arousal: 20 },
          } as const;
          update.dynamics.reflection = {
            thought: reflection.thought,
            basedOnSequence: event.sequence,
          };
          update.dynamics.mood = { ...moods[reflection.mood] };
          actor.dynamics = structuredClone(update.dynamics);
        }
      }
      await this.repository.commitEvent(
        event,
        state,
        toPublicSnapshot(state),
        this.lease.fencingToken,
        {},
        this.clock.now().getTime(),
      );
      this.rootDiagnostics?.record({
        kind: 'action-committed',
        episodeId: episode.id,
        worldSequence: event.sequence,
        agentId: event.payload.agentId,
        actionType: event.payload.action.type,
      });
      if (decision?.reason === 'accepted') {
        this.diagnostics?.accepted(
          this.providerKind,
          episode.id,
          event.sequence,
        );
      }
      await this.repository.saveCheckpoint(
        {
          version: 1,
          episodeId: episode.id,
          sequence: state.sequence,
          capturedAt: state.updatedAt,
          state,
        },
        this.lease.fencingToken,
        this.clock.now().getTime(),
      );
    } catch (error) {
      this.rootDiagnostics?.record({ kind: 'worker-error' });
      throw error;
    } finally {
      this.busy = false;
    }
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
    while (this.busy) await new Promise((resolve) => setTimeout(resolve, 10));
    await this.release();
  }
}
