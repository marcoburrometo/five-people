import { DailyBudget, stepWithAgent } from '@five-people/agent-engine';
import type { DecisionProvider } from '@five-people/ai-provider';
import {
  type PublicSnapshot,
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
  type Clock,
  createSeededRandom,
  createSimulationState,
  replayWorldEvents,
} from '@five-people/world-engine';
import type { LiveDiagnostics } from './diagnostics.ts';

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
          includeRootInterventions: this.providerKind === 'fake',
        },
      );
      if (decision && decision.reason !== 'accepted') {
        if (this.diagnostics)
          this.diagnostics.fallback(decision.reason, decision.detail);
        else console.error(`Agent decision fallback: ${decision.reason}`);
      }
      if (!step.result?.ok || episodeAt(this.clock.now()).id !== episode.id)
        return;
      const { event, state } = step.result;
      await this.repository.commitEvent(
        event,
        state,
        toPublicSnapshot(state),
        this.lease.fencingToken,
        {},
        this.clock.now().getTime(),
      );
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
