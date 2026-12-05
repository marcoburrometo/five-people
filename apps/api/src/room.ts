import {
  DailyBudget,
  decideAgentAction,
  validateAgentAction,
} from '@five-people/agent-engine';
import type { DecisionProvider } from '@five-people/ai-provider';
import {
  OfficeSetupSchema,
  type PublicEpisode,
  PublicPremiseSchema,
  type PublicSnapshot,
  type PublicWorldEvent,
  PublishCastRequestSchema,
  PublishPremiseRequestSchema,
  publicGeneratedProfiles,
  type RootDiagnostic,
  RootEpisodeRestartRequestSchema,
  RootInitialSetupSchema,
  SuggestionPlanStepSchema,
  toPublicSnapshot,
  toPublicWorldEvent,
  type WorldEvent,
  type WorldState,
} from '@five-people/contracts';
import {
  type DirectorJob,
  type EpisodeListing,
  EpisodeRestartConflictError,
  type FirestoreSimulationRepository,
  restoreFromRepository,
  type WorkerLease,
} from '@five-people/database';
import {
  createOfficeWorld,
  createScenarioWorld,
  officeScenario,
  restartRoomLayout,
  scenarioTemplates,
  selectScenario,
} from '@five-people/scenarios';
import {
  applyRootIntervention,
  applySceneChanges,
  type Clock,
  createKeyedRandom,
  type RandomSource,
  reduceWorld,
  replayWorldEvents,
} from '@five-people/world-engine';
import type { CastProfileProvider } from './cast-profiles.ts';
import { diagnosticSerializedOutputShape } from './diagnostic-output.ts';
import type { LiveDiagnostics } from './diagnostics.ts';
import type { DirectorProvider } from './director.ts';
import type { OfficeSetupProvider } from './office-setup.ts';
import { containsCredential, type ReflectionProvider } from './reflections.ts';
import type { RootDiagnostics } from './root-diagnostics.ts';
import type { SuggestionAssessor } from './suggestion-assessment.ts';
import {
  applySuggestionStep,
  hasAmbiguousAnimalRemoval,
  normalizeSuggestionPlan,
  preflightSuggestionPlan,
} from './suggestion-execution.ts';
import type { SuggestionModerator } from './suggestion-moderation.ts';
import type { SuggestionPlanner } from './suggestion-plan.ts';

const DAY_MS = 86_400_000;
const RESPONSE_BIAS = 0.7;

export class ReplayNotFoundError extends Error {
  constructor() {
    super('Replay not found');
  }
}

export class UnsafePublicPremiseError extends Error {
  constructor() {
    super('Public premise contains private content or credentials');
  }
}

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
  private readonly scenarioCatalogue: boolean;
  private readonly simulationControls: boolean;
  private readonly requireViewers: boolean;
  private readonly sharedPresence: boolean;
  private viewersPresent = false;
  private viewersSynchronized = false;
  private viewersRevision = 0;
  private pendingDepartures = 0;
  private readonly idleTickMs: number;
  private lastProgressAt: number;
  private readonly directorProvider: DirectorProvider | undefined;
  private directorInFlight = false;
  private suggestionPlanning = false;
  private readonly suggestionAssessor: SuggestionAssessor | undefined;
  private readonly suggestionPlanner: SuggestionPlanner | undefined;
  private readonly planSpeechModerator: SuggestionModerator | undefined;
  private readonly officeSetupProvider: OfficeSetupProvider | undefined;
  private readonly castProfileProvider: CastProfileProvider | undefined;
  private readonly random: RandomSource | undefined;
  private lastSpontaneousSceneSequence = -50;
  private initializedDailyEpisodeId: string | undefined;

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
      scenarioCatalogue?: boolean;
      simulationControls?: boolean;
      requireViewers?: boolean;
      sharedPresence?: boolean;
      idleTickMs?: number;
      directorProvider?: DirectorProvider;
      suggestionAssessor?: SuggestionAssessor;
      suggestionPlanner?: SuggestionPlanner;
      planSpeechModerator?: SuggestionModerator;
      officeSetupProvider?: OfficeSetupProvider;
      castProfileProvider?: CastProfileProvider;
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
    this.scenarioCatalogue = options?.scenarioCatalogue === true;
    this.simulationControls = options?.simulationControls === true;
    this.requireViewers = options?.requireViewers === true;
    this.sharedPresence = options?.sharedPresence === true;
    if (this.sharedPresence && !this.requireViewers)
      throw new TypeError('Shared presence requires viewer gating');
    this.idleTickMs = options?.idleTickMs ?? 0;
    if (!Number.isSafeInteger(this.idleTickMs) || this.idleTickMs < 0)
      throw new TypeError('idleTickMs must be a non-negative integer');
    this.lastProgressAt = clock.now().getTime();
    this.directorProvider = options?.directorProvider;
    this.suggestionAssessor = options?.suggestionAssessor;
    this.suggestionPlanner = options?.suggestionPlanner;
    this.planSpeechModerator = options?.planSpeechModerator;
    this.officeSetupProvider = options?.officeSetupProvider;
    this.castProfileProvider = options?.castProfileProvider;
    this.random = options?.random;
  }

  async currentEpisode(now = this.clock.now()) {
    const episode = episodeAt(now);
    return this.episodeRestarts
      ? this.repository.currentLiveEpisode(episode, now.getTime())
      : episode;
  }

  private async initialWorld(episode: PublicEpisode): Promise<WorldState> {
    if (!this.scenarioCatalogue)
      return createOfficeWorld(episode.id, episode.startsAt);
    const initial = await this.repository.loadInitialCheckpoint(episode.id);
    if (!initial) throw new Error('Initial checkpoint unavailable');
    return initial;
  }

  private async ensureDailyEpisode(): Promise<void> {
    if (!this.scenarioCatalogue || !this.episodeRestarts) return;
    const now = this.clock.now();
    const day = episodeAt(now);
    if (this.initializedDailyEpisodeId === day.id) return;
    const active = await this.currentEpisode(now);
    if (active.id !== day.id) return;
    const token = await this.repository.claimDailyInitialization(
      day.id,
      this.workerId,
      Math.max(60_000, this.timeoutMs * 2 + 10_000),
      now.getTime(),
    );
    if (token === undefined) {
      if (await this.repository.loadInitialCheckpoint(day.id))
        this.initializedDailyEpisodeId = day.id;
      return;
    }
    const scenarioId = selectScenario(
      createKeyedRandom(`daily-scenario-v1:${day.id}`),
    );
    const scenario = scenarioTemplates.find((entry) => entry.id === scenarioId);
    if (!scenario) throw new Error('Daily scenario template unavailable');
    let setup: ReturnType<typeof OfficeSetupSchema.parse> | undefined;
    if (this.officeSetupProvider) {
      try {
        setup = OfficeSetupSchema.parse(
          await this.officeSetupProvider(
            undefined,
            day.id,
            (inputTokens, outputTokens) =>
              this.rootDiagnostics?.record({
                kind: 'provider-usage',
                purpose: 'office-setup',
                provider: this.providerKind,
                inputTokens,
                outputTokens,
                estimatedCost:
                  inputTokens * this.budget.options.inputCostPerToken +
                  outputTokens * this.budget.options.outputCostPerToken,
              }),
            scenarioId,
          ),
        );
      } catch {
        console.error(
          'Daily setup generation failed; using the authored scenario setup.',
        );
      }
    } else {
      console.error(
        'Daily setup generation unavailable; using the authored scenario setup.',
      );
    }
    const episode = { ...day, scenarioId, scenario: scenario.title };
    const initial = createScenarioWorld(scenarioId, day.id, day.startsAt, {
      ...(setup ? { setup } : {}),
    });
    await this.repository.initializeDailyEpisode(
      episode,
      initial,
      this.workerId,
      token,
      this.clock.now().getTime(),
      !setup,
    );
    this.initializedDailyEpisodeId = day.id;
    if (setup) await this.autoPublishDailySetup(day.id, setup.premise);
  }

  // Midnight episodes are published without admin review; failures leave the
  // manual review flow available.
  private async autoPublishDailySetup(episodeId: string, premise: string) {
    try {
      await this.publishPremise({
        expectedEpisodeId: episodeId,
        text: premise,
      });
    } catch {
      console.error('Daily plot auto-publish skipped; admin review required.');
    }
    if (!this.castProfileProvider) return;
    try {
      const { profiles } = await this.draftCast(episodeId);
      await this.publishCast({ expectedEpisodeId: episodeId, profiles });
    } catch {
      console.error('Daily cast auto-publish skipped; admin review required.');
    }
  }

  async restartEpisode(
    userId: string,
    value: unknown,
    audit?: { id: string; actorId: string; at: string },
  ) {
    if (!this.episodeRestarts) throw new Error('Episode restart unavailable');
    const request = RootEpisodeRestartRequestSchema.parse(value);
    let setup: ReturnType<typeof OfficeSetupSchema.parse> | undefined;
    let setupFallback: true | undefined;
    if (this.officeSetupProvider) {
      const existing = await this.repository.existingEpisodeRestart(
        userId,
        request,
      );
      if (existing) return existing;
      try {
        setup = OfficeSetupSchema.parse(
          await this.officeSetupProvider(
            request.text,
            request.idempotencyKey,
            (inputTokens, outputTokens) =>
              this.rootDiagnostics?.record({
                kind: 'provider-usage',
                purpose: 'office-setup',
                provider: this.providerKind,
                inputTokens,
                outputTokens,
                estimatedCost:
                  inputTokens * this.budget.options.inputCostPerToken +
                  outputTokens * this.budget.options.outputCostPerToken,
              }),
            request.scenarioId,
          ),
        );
      } catch {
        console.error(
          'Episode setup generation failed; using the authored setup.',
        );
        setupFallback = true;
      }
    } else if (this.scenarioCatalogue || request.scenarioId) {
      console.error(
        'Episode setup generation unavailable; using the authored setup.',
      );
      setupFallback = true;
    }
    const now = this.clock.now();
    const day = episodeAt(now);
    const previous = await this.repository.loadInitialCheckpoint(
      request.expectedEpisodeId,
    );
    const roomLayout = restartRoomLayout(
      `${day.id}-r-${request.idempotencyKey}`,
      setup?.roomTheme ?? 'office',
      previous?.map.id,
    );
    const scenario = request.scenarioId
      ? scenarioTemplates.find((entry) => entry.id === request.scenarioId)
      : undefined;
    if (request.scenarioId && !scenario)
      throw new Error('Scenario template unavailable');
    const episode = {
      ...day,
      id: `${day.id}-r-${request.idempotencyKey}`,
      startsAt: now.toISOString(),
      scenarioId: scenario?.id ?? roomLayout.scenarioId,
      scenario: scenario?.title ?? roomLayout.title,
    };
    const initial = request.scenarioId
      ? createScenarioWorld(request.scenarioId, episode.id, episode.startsAt, {
          ...(previous ? { previousMapId: previous.map.id } : {}),
          ...(setup ? { setup } : {}),
          ...(request.text ? { initialSuggestion: request.text } : {}),
        })
      : createOfficeWorld(episode.id, episode.startsAt, {
          restartLayout: roomLayout,
          ...(setup ? { setup } : {}),
          ...(request.text ? { initialSuggestion: request.text } : {}),
        });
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
            payload: { text: request.text, memoryVersion: 1 as const },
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
      setupFallback,
    );
  }

  async existingEpisodeRestart(userId: string, value: unknown) {
    if (!this.episodeRestarts) throw new Error('Episode restart unavailable');
    return this.repository.existingEpisodeRestart(userId, value);
  }

  async initialSetup() {
    const episode = await this.currentEpisode();
    const [
      initial,
      suggestion,
      reviewedProfiles,
      publishedPremise,
      setupFallback,
    ] = await Promise.all([
      this.repository.loadInitialCheckpoint(episode.id),
      this.repository.initialRestartSuggestion(episode.id),
      this.repository.reviewedCast(episode.id),
      this.repository.publicPremise(episode.id),
      this.scenarioCatalogue
        ? this.repository.initialSetupFallback(episode.id)
        : Promise.resolve(undefined),
    ]);
    if (!initial) throw new Error('Initial checkpoint unavailable');
    if ((await this.currentEpisode()).id !== episode.id)
      throw new Error('Episode changed while reading initial setup');
    return RootInitialSetupSchema.parse({
      episode,
      suggestion,
      reviewedProfiles,
      publishedPremise,
      ...(setupFallback !== undefined ? { setupFallback } : {}),
      agents: initial.agents.map(({ id, name, private: state }) => ({
        id,
        name,
        goals: state.goals,
        secrets: state.secrets,
        ...(state.narrative ? { narrative: state.narrative } : {}),
        ...(state.setup ? { setup: state.setup } : {}),
        ...(state.backgroundInfluence
          ? { backgroundInfluence: state.backgroundInfluence }
          : {}),
      })),
    });
  }

  async publicPremise(episodeId?: string) {
    const episode = { id: episodeId ?? (await this.currentEpisode()).id };
    const text = await this.repository.publicPremise(episode.id);
    const initial =
      this.scenarioCatalogue && !episode.id.includes('-r-') && !text
        ? await this.repository.loadInitialCheckpoint(episode.id)
        : undefined;
    if (
      this.scenarioCatalogue &&
      !episode.id.includes('-r-') &&
      !text &&
      !initial
    )
      throw new Error('Episode is being prepared');
    return PublicPremiseSchema.parse({
      episodeId: episode.id,
      text:
        text ??
        (episode.id.includes('-r-') ||
        (this.scenarioCatalogue &&
          initial?.agents.some((agent) => agent.private.setup))
          ? null
          : officeScenario.setting),
    });
  }

  async validatePublicPremise(value: unknown) {
    const request = PublishPremiseRequestSchema.parse(value);
    const episode = await this.currentEpisode();
    if (episode.id !== request.expectedEpisodeId)
      throw new EpisodeRestartConflictError();
    const [initial, suggestion] = await Promise.all([
      this.repository.loadInitialCheckpoint(episode.id),
      this.repository.initialRestartSuggestion(episode.id),
    ]);
    if (!initial) throw new Error('Initial checkpoint unavailable');
    const privateContent = [
      ...(suggestion ? [suggestion] : []),
      ...initial.agents.flatMap(({ private: state }) => [
        ...state.goals,
        ...state.secrets,
        ...state.memories.map((memory) => memory.content),
        ...(state.backgroundInfluence ? [state.backgroundInfluence.past] : []),
      ]),
    ].map((text) => text.normalize('NFKC').toLowerCase().trim());
    const candidate = request.text.normalize('NFKC').toLowerCase();
    if (
      containsCredential(request.text) ||
      privateContent.some((text) => text && candidate.includes(text))
    )
      throw new UnsafePublicPremiseError();
    return request;
  }

  async publishPremise(
    value: unknown,
    audit?: { id: string; actorId: string; at: string },
  ) {
    const request = await this.validatePublicPremise(value);
    await this.repository.publishPremise(
      request.expectedEpisodeId,
      request.text,
      this.clock.now().getTime(),
      audit,
    );
    return PublicPremiseSchema.parse({
      episodeId: request.expectedEpisodeId,
      text: request.text,
    });
  }

  async draftCast(expectedEpisodeId: string) {
    if (!this.castProfileProvider)
      throw new Error('Cast profile generation unavailable');
    const { episode, snapshot } = await this.snapshot();
    if (episode.id !== expectedEpisodeId)
      throw new EpisodeRestartConflictError();
    const premise = await this.publicPremise();
    if (premise.episodeId !== episode.id)
      throw new EpisodeRestartConflictError();
    const profiles = await this.castProfileProvider(
      snapshot.agents,
      premise.text,
    );
    if ((await this.currentEpisode()).id !== episode.id)
      throw new EpisodeRestartConflictError();
    return { episodeId: episode.id, profiles };
  }

  async validatePublicCast(value: unknown) {
    const request = PublishCastRequestSchema.parse(value);
    const episode = await this.currentEpisode();
    if (episode.id !== request.expectedEpisodeId)
      throw new EpisodeRestartConflictError();
    const [initial, suggestion] = await Promise.all([
      this.repository.loadInitialCheckpoint(episode.id),
      this.repository.initialRestartSuggestion(episode.id),
    ]);
    if (!initial) throw new Error('Initial checkpoint unavailable');
    const ids = new Set(initial.agents.map(({ id }) => id));
    if (request.profiles.some(({ agentId }) => !ids.has(agentId)))
      throw new UnsafePublicPremiseError();
    const privateContent = [
      ...(suggestion ? [suggestion] : []),
      ...initial.agents.flatMap(({ private: state }) => [
        ...state.goals,
        ...state.secrets,
        ...state.memories.map((memory) => memory.content),
        ...(state.backgroundInfluence ? [state.backgroundInfluence.past] : []),
      ]),
    ].map((text) => text.normalize('NFKC').toLowerCase().trim());
    for (const profile of request.profiles) {
      for (const text of [
        profile.role,
        ...profile.traits,
        profile.history,
        ...(profile.publicGoal ? [profile.publicGoal] : []),
      ]) {
        const candidate = text.normalize('NFKC').toLowerCase();
        if (
          containsCredential(text) ||
          privateContent.some((value) => value && candidate.includes(value))
        )
          throw new UnsafePublicPremiseError();
      }
    }
    return request;
  }

  async publishCast(
    value: unknown,
    audit?: { id: string; actorId: string; at: string },
  ) {
    const request = await this.validatePublicCast(value);
    await this.repository.publishCast(
      request.expectedEpisodeId,
      request.profiles,
      this.clock.now().getTime(),
      audit,
    );
    return { episodeId: request.expectedEpisodeId, profiles: request.profiles };
  }

  private async addReviewedCast(snapshot: PublicSnapshot) {
    const profiles = await this.repository.reviewedCast(snapshot.episodeId);
    if (!profiles) return;
    const byId = new Map(
      profiles.map(({ agentId, ...profile }) => [agentId, profile]),
    );
    for (const agent of snapshot.agents) {
      const profile = byId.get(agent.id);
      if (profile) agent.reviewedProfile = profile;
    }
  }

  async snapshot(): Promise<{
    episode: PublicEpisode;
    snapshot: PublicSnapshot;
  }> {
    let episode = await this.currentEpisode();
    let snapshot = await this.repository.loadLatestPublicSnapshot(episode.id);
    if (this.scenarioCatalogue && !snapshot) {
      const initial = await this.repository.loadInitialCheckpoint(episode.id);
      if (!initial) throw new Error('Episode is being prepared');
      snapshot = toPublicSnapshot(initial);
    }
    if (this.scenarioCatalogue) {
      const current = await this.currentEpisode();
      if (current.id !== episode.id)
        throw new Error('Episode changed while loading');
      episode = current;
    }
    const publicSnapshot =
      snapshot ??
      toPublicSnapshot(createOfficeWorld(episode.id, episode.startsAt));
    if (
      episode.id.includes('-r-') &&
      publicSnapshot.agents.some((agent) => !agent.narrative && !agent.profile)
    ) {
      const initial = await this.repository.loadInitialCheckpoint(episode.id);
      if (initial) {
        const prompt = await this.repository.initialRestartSuggestion(
          episode.id,
        );
        const profiles = publicGeneratedProfiles(initial, prompt);
        for (const agent of publicSnapshot.agents) {
          const profile = profiles.get(agent.id);
          if (!agent.profile && profile) agent.profile = profile;
        }
      }
    }
    await this.addReviewedCast(publicSnapshot);
    return {
      episode,
      snapshot: publicSnapshot,
    };
  }

  async events(episodeId: string, after: number, limit?: number) {
    return this.repository.readPublicEventsAfter(episodeId, after, limit);
  }

  private async replaySnapshot(
    episodeId: string,
    initial: WorldState,
    stored = true,
  ) {
    const replaySnapshot = toPublicSnapshot(initial);
    if (stored && episodeId.includes('-r-')) {
      const prompt = await this.repository.initialRestartSuggestion(episodeId);
      const profiles = publicGeneratedProfiles(initial, prompt);
      for (const agent of replaySnapshot.agents) {
        const profile = profiles.get(agent.id);
        if (!agent.profile && profile) agent.profile = profile;
      }
    }
    await this.addReviewedCast(replaySnapshot);
    return replaySnapshot;
  }

  private toPublicEpisode(listing: EpisodeListing): PublicEpisode {
    if (listing.episode) return listing.episode;
    const { id, startsAt, scenarioId } = listing.legacy ?? {};
    if (!id || !startsAt || !scenarioId)
      throw new Error('Episode metadata unavailable');
    const dayEnd = (Math.floor(Date.parse(startsAt) / DAY_MS) + 1) * DAY_MS;
    return {
      id,
      scenarioId,
      scenario:
        scenarioTemplates.find((entry) => entry.id === scenarioId)?.title ??
        officeScenario.title,
      startsAt,
      endsAt: new Date(dayEnd).toISOString(),
    };
  }

  async replayCatalog(limit = 30) {
    const [current, listings] = await Promise.all([
      this.currentEpisode(),
      this.repository.listPublicEpisodes(limit),
    ]);
    const replays = listings.flatMap((listing) => {
      const episode = this.toPublicEpisode(listing);
      const isCurrent = episode.id === current.id;
      return listing.latestSequence > 0 || isCurrent
        ? [{ episode, eventCount: listing.latestSequence, current: isCurrent }]
        : [];
    });
    return { replays };
  }

  async isFinishedEpisode(episodeId: string) {
    if ((await this.currentEpisode()).id === episodeId) return false;
    const listing = await this.repository.publicEpisodeListing(episodeId);
    return listing !== undefined && listing.latestSequence > 0;
  }

  async replay(episodeId?: string) {
    const current = await this.currentEpisode();
    if (episodeId !== undefined && episodeId !== current.id) {
      const listing = await this.repository.publicEpisodeListing(episodeId);
      const initial = listing
        ? await this.repository.loadInitialCheckpoint(episodeId)
        : undefined;
      if (!listing || !initial) throw new ReplayNotFoundError();
      return {
        episode: this.toPublicEpisode(listing),
        snapshot: await this.replaySnapshot(episodeId, initial),
        throughSequence: listing.latestSequence,
      };
    }
    const { episode, snapshot } = await this.snapshot();
    const initial = await this.repository.loadInitialCheckpoint(episode.id);
    if (!initial && snapshot.sequence !== 0)
      throw new Error('Initial checkpoint unavailable');
    return {
      episode,
      snapshot: await this.replaySnapshot(
        episode.id,
        initial ?? (await this.initialWorld(episode)),
        initial !== undefined,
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
        this.lastProgressAt = this.clock.now().getTime();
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
    const speaker = agents.find((agent) =>
      agent.private.memories.some(
        (memory) =>
          memory.sourceSequence === world.sequence &&
          memory.provenance === 'reported-speech' &&
          memory.content.startsWith(`{"agentId":${JSON.stringify(agent.id)},`),
      ),
    );
    const hearers = speaker
      ? agents.filter(
          (agent) =>
            agent.id !== speaker.id &&
            agent.private.memories.some(
              (memory) =>
                memory.sourceSequence === world.sequence &&
                memory.provenance === 'reported-speech',
            ),
        )
      : [];
    const pool =
      hearers.length > 0 && random.next() < RESPONSE_BIAS ? hearers : agents;
    return pool[draw(pool.length)];
  }

  private viewerGateBlocks(idle: boolean): boolean {
    return (
      this.requireViewers &&
      !idle &&
      (!this.viewersPresent || !this.viewersSynchronized)
    );
  }

  private async runTick(): Promise<void> {
    let agentId: string | undefined;
    try {
      await this.ensureDailyEpisode();
      let idle = false;
      const prepared = await this.exclusive(async () => {
        if (this.requireViewers) {
          await this.synchronizeViewers();
          if (!this.viewersPresent || !this.viewersSynchronized) {
            // With nobody watching, advance one iteration per idle interval.
            idle =
              this.idleTickMs > 0 &&
              !this.viewersPresent &&
              this.viewersSynchronized &&
              this.clock.now().getTime() - this.lastProgressAt >=
                this.idleTickMs;
            if (!idle) return;
          }
          this.lastProgressAt = this.clock.now().getTime();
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
        if (this.lease && this.lease.expiresAt <= now.getTime())
          this.lease = undefined;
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

        const initial = await this.initialWorld(episode);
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
              capturedAt: world.updatedAt,
              state: world,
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
            payload: { text: intervention.text, memoryVersion: 1 as const },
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
        if (this.suggestionPlanning) return;
        if (this.rootInterventions && this.suggestionPlanner) {
          const planned = await this.repository.nextDirectorJob(
            episode.id,
            'plan',
            now.getTime(),
          );
          if (planned?.plan) {
            if (planned.plan.episodeId !== episode.id) {
              await this.repository.finishDirectorJob(
                episode.id,
                planned,
                lease.fencingToken,
                now.getTime(),
                planned.plan.nextStep === 0 ? 'reset-plan' : 'impossible',
              );
              if (planned.plan.nextStep !== 0)
                this.rootDiagnostics?.record({
                  kind: 'director-finished',
                  reason: 'impossible',
                  queueSequence: planned.queueSequence,
                  directorSequence: planned.sequence,
                  episodeId: episode.id,
                  suggestionFailure:
                    'A partially executed plan belongs to another episode',
                });
              return;
            }
            const remaining = planned.plan.steps.slice(planned.plan.nextStep);
            const checked = preflightSuggestionPlan(world, remaining, now);
            const step = remaining[0];
            if (!checked.ok || !step) {
              await this.repository.finishDirectorJob(
                episode.id,
                planned,
                lease.fencingToken,
                now.getTime(),
                'impossible',
              );
              this.rootDiagnostics?.record({
                kind: 'director-finished',
                reason: 'impossible',
                queueSequence: planned.queueSequence,
                directorSequence: planned.sequence,
                episodeId: episode.id,
                suggestionFailure: step
                  ? 'Remaining plan failed world-rule preflight'
                  : 'Remaining plan has no executable step',
              });
              return;
            }
            const applied = applySuggestionStep(
              world,
              step,
              now,
              `suggestion-${planned.sequence}-${planned.plan.nextStep}-${world.sequence + 1}`,
            );
            if (!applied.ok)
              throw new Error('Preflighted suggestion step failed');
            await this.repository.commitEvent(
              applied.event,
              applied.state,
              toPublicSnapshot(applied.state),
              lease.fencingToken,
              {},
              now.getTime(),
              undefined,
              { job: planned, planAdvance: applied.advance },
            );
            await this.repository.saveCheckpoint(
              {
                version: 1,
                episodeId: episode.id,
                sequence: applied.state.sequence,
                capturedAt: applied.state.updatedAt,
                state: applied.state,
              },
              lease.fencingToken,
              this.clock.now().getTime(),
            );
            return;
          }
          const awaitingPlan = await this.repository.nextDirectorJob(
            episode.id,
            'planning',
            now.getTime(),
          );
          if (awaitingPlan?.durable) return;
        }
        const selected = this.pickAgent(world);
        if (!selected || this.inFlight.has(selected.id)) return;
        agentId = selected.id;
        this.inFlight.add(agentId);
        return {
          episode,
          world,
          agentId,
          fencingToken: lease.fencingToken,
        };
      }).finally(() => {
        this.preparing = false;
        this.startDirector();
      });
      if (!prepared) return;
      const { episode, world, fencingToken } = prepared;
      const selectedId = prepared.agentId;
      if (
        this.lease?.fencingToken !== fencingToken ||
        this.stopping ||
        this.viewerGateBlocks(idle)
      )
        return;
      let decision = await decideAgentAction(world, selectedId, {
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
        this.viewerGateBlocks(idle) ||
        (this.simulationControls &&
          !(await this.repository.simulationControl()).running)
      )
        return;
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
          await this.initialWorld(episode),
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
            current,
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
          ...(decision.invalidOutput
            ? {
                outputShape: diagnosticSerializedOutputShape(
                  decision.invalidOutput,
                ),
              }
            : {}),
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
        await this.repository.commitEvent(
          event,
          state,
          toPublicSnapshot(state),
          renewed.fencingToken,
          {},
          this.clock.now().getTime(),
          undefined,
          decision.sceneSignal && event.payload.action.type === 'SPEAK'
            ? { signal: event.payload.action.text }
            : undefined,
        );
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
      this.startDirector();
    }
  }

  private startDirector() {
    if (
      !this.rootInterventions ||
      (!this.directorProvider && !this.suggestionPlanner) ||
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
        'planning',
        now.getTime(),
      );
      if (
        !job ||
        (job.retryAfter !== undefined && now.getTime() < job.retryAfter)
      )
        return;
      const world = await restoreFromRepository<WorldState, WorldEvent>(
        this.repository,
        episode.id,
        await this.initialWorld(episode),
        replayWorldEvents,
      );
      if (viewerRevision !== this.viewersRevision || this.lease !== lease)
        return;
      return {
        episode,
        job,
        world,
        snapshot: toPublicSnapshot(world),
        fencingToken: lease.fencingToken,
      };
    });
    if (!prepared) return;
    if (prepared.job.durable && this.suggestionPlanner) {
      this.suggestionPlanning = true;
      try {
        await this.planSuggestion(prepared);
      } finally {
        this.suggestionPlanning = false;
      }
      return;
    }
    if (prepared.job.durable) {
      await this.exclusive(async () => {
        const now = this.clock.now();
        if (
          this.episodeId !== prepared.episode.id ||
          (await this.currentEpisode(now)).id !== prepared.episode.id ||
          this.lease?.fencingToken !== prepared.fencingToken
        )
          return;
        await this.repository.finishDirectorJob(
          prepared.episode.id,
          prepared.job,
          prepared.fencingToken,
          now.getTime(),
          'provider-error',
        );
        this.rootDiagnostics?.record({
          kind: 'director-finished',
          reason: 'provider-error',
          detail: 'Suggestion planner unavailable; retrying',
        });
      });
      return;
    }
    if (!this.directorProvider) return;
    const result = await this.directorProvider(
      prepared.job,
      prepared.snapshot,
      (inputTokens, outputTokens) => {
        this.rootDiagnostics?.record({
          kind: 'provider-usage',
          purpose: 'director',
          provider: this.providerKind,
          queueSequence: prepared.job.queueSequence,
          directorSequence: prepared.job.sequence,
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
      (result.outcome === 'change' ||
        result.outcome === 'change-multiple' ||
        result.outcome === 'change-and-social') &&
      prepared.job.durable
        ? await this.suggestionAssessor?.(
            prepared.job,
            prepared.snapshot,
            result.outcome === 'change'
              ? { type: 'scene', change: result.change }
              : {
                  type: 'scenes',
                  changes: result.changes,
                  social: result.outcome === 'change-and-social',
                },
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
          'none',
        );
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
      if (
        result.outcome === 'change' ||
        result.outcome === 'change-multiple' ||
        result.outcome === 'change-and-social'
      ) {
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
          await this.initialWorld(prepared.episode),
          replayWorldEvents,
        );
        let changed: ReturnType<typeof applySceneChanges>;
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
          const proposed =
            result.outcome === 'change' ? [result.change] : result.changes;
          const objectIds = new Map<string, string>();
          const changes = proposed.map((change, index) => {
            if (change.type === 'add-object') {
              if (objectIds.has(change.object.id))
                throw new Error('Director plan has duplicate object IDs');
              const id = prepared.job.durable
                ? `context-suggestion-${prepared.job.sequence}${index ? `-${index + 1}` : ''}`
                : `context-object-${prepared.job.sequence}${index ? `-${index + 1}` : ''}`;
              objectIds.set(change.object.id, id);
              return { ...change, object: { ...change.object, id } };
            }
            return change.type === 'remove-object'
              ? {
                  ...change,
                  objectId: objectIds.get(change.objectId) ?? change.objectId,
                }
              : change;
          });
          changed = applySceneChanges(
            current,
            changes,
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
          {
            job: prepared.job,
            ...(result.outcome === 'change-and-social'
              ? { compoundSocial: true }
              : {}),
          },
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

  private async planSuggestion(
    prepared: {
      episode: PublicEpisode;
      job: DirectorJob;
      world: WorldState;
      snapshot: PublicSnapshot;
      fencingToken: number;
    },
    preflightFailed = false,
  ) {
    if (!this.suggestionPlanner) return;
    const previousEvents: PublicWorldEvent[] = [];
    let previousUnavailable = false;
    if (prepared.job.physicalConsequence) {
      const previous = prepared.job.physicalConsequence;
      if (previous.episodeId !== prepared.episode.id) {
        previousUnavailable = true;
      } else {
        const [event] = await this.repository.readPublicEventsAfter(
          previous.episodeId,
          previous.eventSequence - 1,
          1,
        );
        if (!event || event.eventId !== previous.eventId)
          throw new Error('Previous suggestion consequence is unavailable');
        previousEvents.push(event);
      }
    }
    let result = previousUnavailable
      ? { outcome: 'impossible' as const }
      : await this.suggestionPlanner(
          prepared.job,
          prepared.snapshot,
          (inputTokens, outputTokens) =>
            this.rootDiagnostics?.record({
              kind: 'provider-usage',
              purpose: 'director',
              provider: this.providerKind,
              episodeId: prepared.episode.id,
              worldSequence: prepared.world.sequence,
              inputTokens,
              outputTokens,
              estimatedCost:
                inputTokens * this.budget.options.inputCostPerToken +
                outputTokens * this.budget.options.outputCostPerToken,
            }),
          previousEvents,
          ({ detail, outputShape }) =>
            this.rootDiagnostics?.record({
              kind: 'director-finished',
              reason: 'invalid-output',
              queueSequence: prepared.job.queueSequence,
              directorSequence: prepared.job.sequence,
              episodeId: prepared.episode.id,
              validationIssues: detail,
              outputShape,
            }),
          preflightFailed,
        );
    let failureDetail: RootDiagnostic['suggestionFailure'] = previousUnavailable
      ? 'A previous consequence belongs to another episode'
      : result.outcome === 'unsupported'
        ? 'Planner could not represent the suggestion'
        : result.outcome === 'error' && result.reason === 'unrelated'
          ? 'Plan did not pass the relevance assessment'
          : undefined;
    const plannerUnsupportedReason =
      result.outcome === 'unsupported' ? result.reason : undefined;
    let steps: ReturnType<typeof normalizeSuggestionPlan> | undefined;
    if (result.outcome === 'plan') {
      const parsed = SuggestionPlanStepSchema.array()
        .min(1)
        .max(8)
        .safeParse(result.steps);
      if (!parsed.success)
        result = {
          outcome: 'error',
          reason: 'invalid-output',
          stage: 'proposal',
        };
    }
    if (
      result.outcome === 'plan' &&
      hasAmbiguousAnimalRemoval(
        result.steps,
        prepared.snapshot,
        prepared.job.text,
      )
    ) {
      result = { outcome: 'unsupported' };
      failureDetail = 'Animal removal could not be identified unambiguously';
    }
    if (result.outcome === 'plan') {
      try {
        steps = normalizeSuggestionPlan(result.steps, prepared.job.sequence);
      } catch (error) {
        const detail =
          error instanceof Error &&
          error.message === 'Duplicate proposed object ID'
            ? 'Plan contains duplicate proposed object IDs'
            : error instanceof Error &&
                error.message === 'Unsupported scene object'
              ? 'Plan contains an unsupported scene object'
              : 'Suggestion plan normalization failed';
        console.error(detail);
        failureDetail = detail;
        result = {
          outcome: 'error',
          reason: 'invalid-output',
          stage: 'normalization',
        };
      }
    }
    if (result.outcome === 'plan' && steps) {
      const dialogue = steps.flatMap((step) =>
        step.type === 'action' &&
        (step.command.action.type === 'SPEAK' ||
          step.command.action.type === 'WHISPER')
          ? [step.command.action.text]
          : [],
      );
      for (const text of dialogue) {
        const normalized = (value: string) =>
          value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
        if (
          containsCredential(text) ||
          normalized(text).includes(normalized(prepared.job.text)) ||
          prepared.world.agents.some((agent) =>
            agent.private.secrets.some(
              (secret) =>
                normalized(secret).length >= 8 &&
                normalized(text).includes(normalized(secret)),
            ),
          )
        ) {
          result = { outcome: 'unsupported' };
          failureDetail = 'Proposed speech failed privacy or safety checks';
          break;
        }
        if (!this.planSpeechModerator) {
          result = { outcome: 'error', reason: 'provider-error' };
          break;
        }
        try {
          if (!(await this.planSpeechModerator(text))) {
            result = { outcome: 'unsupported' };
            failureDetail = 'Proposed speech was rejected by moderation';
            break;
          }
        } catch {
          result = { outcome: 'error', reason: 'provider-error' };
          break;
        }
      }
    }
    if (result.outcome === 'plan' && steps) {
      const checked = preflightSuggestionPlan(
        prepared.world,
        steps,
        this.clock.now(),
      );
      if (!checked.ok) {
        if (!preflightFailed) {
          await this.planSuggestion(prepared, true);
          return;
        }
        result = { outcome: 'impossible' };
        failureDetail = 'Proposed plan failed world-rule preflight';
      } else {
        const assessment = await this.suggestionAssessor?.(
          prepared.job,
          prepared.snapshot,
          {
            type: 'plan',
            steps: result.steps,
            events: checked.events.map(toPublicWorldEvent),
            previousEvents,
            finalSnapshot: toPublicSnapshot(checked.state),
          },
          (inputTokens, outputTokens) =>
            this.recordAssessmentUsage(inputTokens, outputTokens),
        );
        if (assessment !== 'related') {
          result = {
            outcome: 'error',
            reason: assessment === 'unrelated' ? 'unrelated' : 'provider-error',
          };
          if (assessment === 'unrelated')
            failureDetail = 'Plan did not pass the relevance assessment';
        }
      }
    }
    await this.exclusive(async () => {
      const revision = this.viewersRevision;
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
      if (revision !== this.viewersRevision || !lease) return;
      this.lease = lease;
      const current = await restoreFromRepository<WorldState, WorldEvent>(
        this.repository,
        prepared.episode.id,
        await this.initialWorld(prepared.episode),
        replayWorldEvents,
      );
      if (current.sequence !== prepared.world.sequence) return;
      if (result.outcome === 'plan' && steps) {
        await this.repository.finishDirectorJob(
          prepared.episode.id,
          prepared.job,
          lease.fencingToken,
          now.getTime(),
          'plan',
          undefined,
          {
            plan: { episodeId: prepared.episode.id, steps, nextStep: 0 },
            worldSequence: current.sequence,
          },
        );
      } else {
        const retryableResult =
          prepared.job.durable &&
          result.outcome === 'error' &&
          result.reason === 'unrelated';
        await this.repository.finishDirectorJob(
          prepared.episode.id,
          prepared.job,
          lease.fencingToken,
          now.getTime(),
          result.outcome === 'error' ? result.reason : result.outcome,
        );
        this.rootDiagnostics?.record({
          kind: 'director-finished',
          queueSequence: prepared.job.queueSequence,
          directorSequence: prepared.job.sequence,
          episodeId: prepared.episode.id,
          reason:
            result.outcome === 'error'
              ? result.reason === 'unrelated'
                ? 'provider-error'
                : result.reason
              : result.outcome === 'impossible'
                ? 'impossible'
                : 'unsupported',
          suggestionFailure: failureDetail,
          plannerUnsupportedReason,
          detail: retryableResult
            ? 'Plan did not pass relevance assessment; retrying'
            : result.outcome === 'impossible'
              ? 'Suggestion cannot be completed'
              : result.outcome === 'error' && result.stage
                ? `Suggestion planner ${result.stage} failed`
                : undefined,
        });
      }
    });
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
