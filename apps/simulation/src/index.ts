import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DailyBudget, stepWithAgent } from '@five-people/agent-engine';
import {
  createScriptedFakeProvider,
  type TokenUsage,
} from '@five-people/ai-provider';
import type {
  SceneChange,
  WorldEvent,
  WorldState,
} from '@five-people/contracts';
import {
  InMemorySimulationRepository,
  restoreFromRepository,
} from '@five-people/database';
import {
  createOfficeWorld,
  type DirectorBeat,
  type OfficeCharacter,
  officeScenario,
} from '@five-people/scenarios';
import {
  applySceneChange,
  type Clock,
  createSeededRandom,
  createSimulationState,
  replayWorldEvents,
  type SimulationState,
} from '@five-people/world-engine';
import { measureActivity } from './activity.ts';

const START_TIME = '2026-04-06T09:00:00.000Z';
const EPISODE_MINUTES = 60;
const INTERVENTION_MINUTE = 30;
const INPUT_COST_PER_TOKEN = 0.000001;
const OUTPUT_COST_PER_TOKEN = 0.000002;
const REQUESTED_OBJECT_IDS = [
  'experiment-whiteboard',
  'experiment-printer',
] as const;

export interface AudienceIntervention {
  id: string;
  minute: number;
  title: string;
  prompt: string;
}

export interface OfficeReplay {
  version: 1;
  scenarioId: string;
  seed: number;
  durationMinutes: number;
  initialWorld: WorldState;
  narrativeEvents: Array<
    | (DirectorBeat & { kind: 'director' })
    | (AudienceIntervention & { kind: 'audience' })
  >;
  events: WorldEvent[];
}

export interface OfficeExperimentReport {
  version: 1;
  episodeId: string;
  scenario: string;
  seed: number;
  durationMinutes: number;
  eventCount: number;
  cast: Array<{ id: string; name: string; role: string; age: number }>;
  narrativeEvents: {
    directorBeats: number;
    audienceInterventions: number;
    audienceInterventionMinute: number;
  };
  tokenUsage: {
    provider: 'deterministic-fake';
    requests: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCost: number;
    byAgent: Record<string, TokenUsage & { requests: number }>;
  };
  evaluation: {
    activity: ReturnType<typeof measureActivity>;
    groundedEffects: {
      claims: number;
      supportedClaims: number;
      unsupportedClaims: number;
      supportRate: number | null;
    };
    multiObjectCompletion: {
      requested: number;
      committed: number;
      completionRate: number | null;
    };
    diversity: {
      distinctActionPatterns: number;
      actionPatternRepeatRate: number;
      distinctDialogueLines: number;
      dialogueRepeatRate: number;
    };
    replayIntegrity: {
      replayMatchesFinalState: boolean;
    };
    notes: string[];
  };
  coherence: {
    score: number;
    signals: {
      eventSequence: boolean;
      castCoverage: number;
      goalProgression: number;
      directorBeatFollowThrough: number;
      audienceInterventionFollowThrough: boolean;
    };
    notes: string[];
  };
}

export interface OfficeExperimentResult {
  replay: OfficeReplay;
  report: OfficeExperimentReport;
  finalWorld: WorldState;
  replayedWorld: WorldState;
}

export interface OfficeReproducibilityResult {
  seed: number;
  runs: number;
  identicalReplays: boolean;
  identicalReports: boolean;
}

class AcceleratedClock implements Clock {
  private current: number;

  constructor(startTime: string) {
    this.current = Date.parse(startTime);
  }

  now() {
    return new Date(this.current);
  }

  advanceMinute() {
    this.current += 60_000;
  }
}

interface UsageRecord extends TokenUsage {
  agentId: string;
}

function dialogueFor(
  character: OfficeCharacter,
  minute: number,
  activeBeat: DirectorBeat | AudienceIntervention | undefined,
  turn: number,
  visibleObjectKinds: ReadonlySet<string>,
  powerRestorationConfirmed: boolean,
): string {
  if (activeBeat?.minute === minute) {
    const directorLines: Record<string, string> = {
      'review-advanced': `The client moved the review to noon; my ${character.goalSignal} can't wait.`,
      'spreadsheet-override': `The spreadsheet override is unexplained; the ${character.goalSignal} decision needs evidence.`,
      'resignation-draft': `A resignation draft is by the printer; the ${character.goalSignal} question is still open.`,
      'budget-mismatch': `The requisition doesn't match the estimate; we need to settle the ${character.goalSignal}.`,
    };
    if ('kind' in activeBeat && activeBeat.kind === 'audience') {
      return `The anonymous memo could change the ${character.goalSignal} decision; who verified its launch-date claim?`;
    }
    const line = directorLines[activeBeat.id];
    if (line) return line;
  }

  if (
    minute > INTERVENTION_MINUTE + 1 &&
    powerRestorationConfirmed &&
    visibleObjectKinds.has('whiteboard') &&
    visibleObjectKinds.has('printer')
  ) {
    return 'The power is restored after the outage; the whiteboard is here and the printer has arrived.';
  }

  if (
    minute > INTERVENTION_MINUTE &&
    visibleObjectKinds.has('whiteboard') &&
    visibleObjectKinds.has('printer')
  ) {
    return 'The whiteboard is here, and the printer has arrived; I should check the requisition.';
  }

  if (minute > INTERVENTION_MINUTE) {
    const responseLines: Record<string, readonly string[]> = {
      'mara-chen': [
        'The memo could cost me the promotion; I need its source before the client review.',
        'I still want the promotion, but we need to agree who changed the launch date.',
      ],
      'inez-ortega': [
        'I will check the memo against the spreadsheet override before I sign off.',
        'The audit trail may confirm the memo; nobody should edit the override again.',
      ],
      'jules-bennett': [
        'If the memo is right, the prototype deadline changed after my review.',
        'The prototype is ready; I want its ownership recorded before the launch vote.',
      ],
      'noah-patel': [
        'The memo confirms why I will not sign the launch without a quality check.',
        'I will stay for the launch review, but I still need the defect fixed.',
      ],
      'leah-williams': [
        'I am keeping the budget frozen until the memo and requisition reconcile.',
        'The budget stays frozen until the launch estimate has a clear owner.',
      ],
    };
    const lines = responseLines[character.id];
    const line = lines?.[turn % (lines?.length ?? 1)];
    if (line) return line;
  }

  const routineLines: Record<string, readonly string[]> = {
    'mara-chen': [
      'I need the promotion, but I will not approve a launch plan without an audit trail.',
      'The promotion review is at noon; these launch figures have to be defensible.',
      'I can still earn the promotion if we agree who owns the deadline.',
    ],
    'inez-ortega': [
      'I need to trace the spreadsheet override before I sign off.',
      'The override has no owner; I need the original audit trail.',
      'I will not close the audit until the override is explained.',
    ],
    'jules-bennett': [
      'The prototype is mine, and the launch deck should name its designer.',
      'I need my prototype credited before the review goes to the client.',
      'The prototype is ready; I want the design ownership in writing.',
    ],
    'noah-patel': [
      'I will not sign off on the launch while the quality issue remains.',
      'The launch can wait until the reliability check passes.',
      'I am not signing the launch estimate without a fix for the defect.',
    ],
    'leah-williams': [
      'The budget stays frozen until the launch costs reconcile.',
      'I need the budget estimate matched to the signed requisition.',
      'I will release the budget only after the launch costs are verified.',
    ],
  };
  const lines = routineLines[character.id];
  const line = lines?.[turn % (lines?.length ?? 1)];
  if (!line) throw new Error(`No scripted dialogue for ${character.id}`);
  return line;
}

function makeReport(
  seed: number,
  events: readonly WorldEvent[],
  narrativeEvents: OfficeReplay['narrativeEvents'],
  usageRecords: readonly UsageRecord[],
  initialWorld: WorldState,
  requestedSceneChanges: number,
  requestedObjectIds: readonly string[],
  replayMatchesFinalState: boolean,
): OfficeExperimentReport {
  const castIds = new Set(officeScenario.cast.map(({ id }) => id));
  const countsByAgent = new Map<string, number>();
  const goalMentions = new Set<string>();
  const directorAcknowledgments = new Set<string>();
  let interventionReferences = 0;
  let priorTime = Date.parse(START_TIME);
  let eventSequence = events.length === EPISODE_MINUTES + requestedSceneChanges;
  const requestedObjects = new Set(requestedObjectIds);
  const committedObjectIds = new Set<string>();
  let groundedEffectClaims = 0;
  let supportedEffectClaims = 0;
  let lightingChangeCommitted = false;
  let fireEffectCommitted = false;
  let fireActive = Boolean(initialWorld.environment?.fire);
  let lightingOutage = initialWorld.environment?.lighting === 'outage';
  const objectKinds = new Set<string>(
    initialWorld.objects.map(({ kind }) => kind),
  );
  const actionPatterns = new Set<string>();
  const dialogueLines = new Set<string>();
  let actionCount = 0;
  let dialogueCount = 0;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (
      !event ||
      event.sequence !== index + 1 ||
      Date.parse(event.occurredAt) < priorTime
    ) {
      eventSequence = false;
      continue;
    }
    priorTime = Date.parse(event.occurredAt);
    if (event.type === 'world.context_changed') {
      const change = event.payload.change;
      if (change.type === 'add-object') {
        if (requestedObjects.has(change.object.id)) {
          committedObjectIds.add(change.object.id);
        }
        objectKinds.add(change.object.kind);
      } else if (change.type === 'remove-object') {
        const removedObject = initialWorld.objects.find(
          ({ id }) => id === change.objectId,
        );
        if (removedObject) objectKinds.delete(removedObject.kind);
      } else if (change.type === 'lighting') {
        lightingChangeCommitted = true;
        lightingOutage = change.lighting === 'outage';
      } else if (change.type === 'fire') {
        fireEffectCommitted = true;
        fireActive = change.position !== null;
      }
      continue;
    }
    if (
      event.type !== 'action.applied' ||
      !castIds.has(event.payload.agentId)
    ) {
      eventSequence = false;
      continue;
    }
    const agentId = event.payload.agentId;
    countsByAgent.set(agentId, (countsByAgent.get(agentId) ?? 0) + 1);
    actionCount += 1;
    actionPatterns.add(
      JSON.stringify(
        Object.fromEntries(
          Object.entries(event.payload.action).filter(
            ([key]) => key !== 'text',
          ),
        ),
      ),
    );
    const text =
      event.payload.action.type === 'SPEAK' ? event.payload.action.text : '';
    if (text) {
      dialogueCount += 1;
      dialogueLines.add(text.trim().toLocaleLowerCase());
      const lower = text.toLocaleLowerCase();
      const claims: Array<() => boolean> = [];
      if (
        /\b(power|outage|electricity)\b/.test(lower) &&
        /\b(back|restored|fixed|repaired|working again)\b/.test(lower)
      ) {
        claims.push(() => lightingChangeCommitted && !lightingOutage);
      }
      if (
        /\b(fire|flames)\b/.test(lower) &&
        /\b(out|extinguished|cleared|gone)\b/.test(lower)
      ) {
        claims.push(() => fireEffectCommitted && !fireActive);
      }
      if (
        /\b(whiteboard|printer)\b/.test(lower) &&
        /\b(appeared|arrived|added|created|is here|are here)\b/.test(lower)
      ) {
        const mentionedKinds = ['whiteboard', 'printer'].filter((kind) =>
          lower.includes(kind),
        );
        claims.push(() =>
          mentionedKinds.every((kind) => objectKinds.has(kind as never)),
        );
      }
      for (const isSupported of claims) {
        groundedEffectClaims += 1;
        if (isSupported()) supportedEffectClaims += 1;
      }
    }
    const profile = officeScenario.cast.find(
      (character) => character.id === agentId,
    );
    if (profile && text.toLowerCase().includes(profile.goalSignal)) {
      goalMentions.add(agentId);
    }
    if (text.toLowerCase().includes('memo')) interventionReferences += 1;
    for (const beat of officeScenario.directorBeats) {
      const beatTime = Date.parse(START_TIME) + beat.minute * 60_000;
      if (
        event.occurredAt === new Date(beatTime).toISOString() &&
        text
          .toLowerCase()
          .includes(
            beat.id === 'review-advanced'
              ? 'review'
              : beat.id === 'spreadsheet-override'
                ? 'override'
                : beat.id === 'resignation-draft'
                  ? 'resignation'
                  : 'requisition',
          )
      ) {
        directorAcknowledgments.add(beat.id);
      }
    }
  }

  const byAgent = Object.fromEntries(
    officeScenario.cast.map(({ id }) => {
      const usage = usageRecords.filter((record) => record.agentId === id);
      return [
        id,
        {
          requests: usage.length,
          inputTokens: usage.reduce(
            (sum, record) => sum + record.inputTokens,
            0,
          ),
          outputTokens: usage.reduce(
            (sum, record) => sum + record.outputTokens,
            0,
          ),
        },
      ];
    }),
  );
  const inputTokens = usageRecords.reduce(
    (sum, record) => sum + record.inputTokens,
    0,
  );
  const outputTokens = usageRecords.reduce(
    (sum, record) => sum + record.outputTokens,
    0,
  );
  const castCoverage =
    officeScenario.cast.filter(({ id }) => (countsByAgent.get(id) ?? 0) >= 3)
      .length / officeScenario.cast.length;
  const goalProgression = goalMentions.size / officeScenario.cast.length;
  const directorBeatFollowThrough =
    directorAcknowledgments.size / officeScenario.directorBeats.length;
  const audienceInterventionFollowThrough = interventionReferences > 0;
  const score =
    (Number(eventSequence) +
      castCoverage +
      goalProgression +
      directorBeatFollowThrough +
      Number(audienceInterventionFollowThrough)) /
    5;

  return {
    version: 1,
    episodeId: `office-seed-${seed}`,
    scenario: officeScenario.title,
    seed,
    durationMinutes: EPISODE_MINUTES,
    eventCount: events.length,
    cast: officeScenario.cast.map(({ id, name, role, age }) => ({
      id,
      name,
      role,
      age,
    })),
    narrativeEvents: {
      directorBeats: officeScenario.directorBeats.length,
      audienceInterventions: narrativeEvents.filter(
        (event) => event.kind === 'audience',
      ).length,
      audienceInterventionMinute:
        narrativeEvents.find((event) => event.kind === 'audience')?.minute ?? 0,
    },
    tokenUsage: {
      provider: 'deterministic-fake',
      requests: usageRecords.length,
      inputTokens,
      outputTokens,
      estimatedCost:
        inputTokens * INPUT_COST_PER_TOKEN +
        outputTokens * OUTPUT_COST_PER_TOKEN,
      byAgent,
    },
    evaluation: {
      activity: measureActivity(initialWorld, events),
      groundedEffects: {
        claims: groundedEffectClaims,
        supportedClaims: supportedEffectClaims,
        unsupportedClaims: groundedEffectClaims - supportedEffectClaims,
        supportRate:
          groundedEffectClaims === 0
            ? null
            : supportedEffectClaims / groundedEffectClaims,
      },
      multiObjectCompletion: {
        requested: requestedObjects.size,
        committed: committedObjectIds.size,
        completionRate:
          requestedObjects.size === 0
            ? null
            : committedObjectIds.size / requestedObjects.size,
      },
      diversity: {
        distinctActionPatterns: actionPatterns.size,
        actionPatternRepeatRate:
          actionCount === 0 ? 0 : 1 - actionPatterns.size / actionCount,
        distinctDialogueLines: dialogueLines.size,
        dialogueRepeatRate:
          dialogueCount === 0 ? 0 : 1 - dialogueLines.size / dialogueCount,
      },
      replayIntegrity: {
        replayMatchesFinalState,
      },
      notes: [
        'Effect claims are a bounded keyword heuristic checked against earlier committed scene changes; a null rate means the run made no detectable claims.',
        'Compound completion counts requested add-object scene changes committed through applySceneChange and verified by repository replay.',
        'Dialogue and action diversity use exact normalized lines and action payload patterns, not a judgment of narrative quality.',
        'Route reports expose only route names and categorical reasons, never decision-context text.',
      ],
    },
    coherence: {
      score,
      signals: {
        eventSequence,
        castCoverage,
        goalProgression,
        directorBeatFollowThrough,
        audienceInterventionFollowThrough,
      },
      notes: [
        'Heuristic score: sequence integrity, cast participation, goal-related dialogue, director-beat follow-through, and response to the audience memo.',
        'Token counts and estimated cost are deterministic fake-provider measurements, not live model usage or a provider quote.',
      ],
    },
  };
}

export async function runOfficeExperiment(
  seed = 42,
): Promise<OfficeExperimentResult> {
  if (!Number.isSafeInteger(seed)) {
    throw new RangeError('Experiment seed must be a safe integer');
  }
  const episodeId = `office-seed-${seed}`;
  const initialWorld = createOfficeWorld(episodeId, START_TIME);
  const clock = new AcceleratedClock(START_TIME);
  let currentMinute = 0;
  let activeBeat: DirectorBeat | AudienceIntervention | undefined;
  const narrativeEvents: OfficeReplay['narrativeEvents'] = [];
  const experimentEvents: WorldEvent[] = [];
  const usageRecords: UsageRecord[] = [];
  const agentTurns = new Map<string, number>();
  let lightingRestoredCommitted = false;
  const fakeProvider = createScriptedFakeProvider((context) => {
    const character = officeScenario.cast.find(
      ({ id }) => id === context.self.id,
    );
    if (!character)
      throw new Error(`Unknown office character ${context.self.id}`);
    const turn = agentTurns.get(character.id) ?? 0;
    agentTurns.set(character.id, turn + 1);
    const text = dialogueFor(
      character,
      currentMinute,
      activeBeat,
      turn,
      new Set(context.objects.map(({ kind }) => kind)),
      lightingRestoredCommitted && context.environment?.lighting === 'normal',
    );
    const action =
      turn % 4 !== 3 ||
      activeBeat?.minute === currentMinute ||
      currentMinute === INTERVENTION_MINUTE
        ? { type: 'SPEAK', text }
        : { type: 'WAIT', seconds: 20 };
    const output = { action };
    const usage = {
      inputTokens: 120 + context.sequence,
      outputTokens: Math.max(1, Math.ceil(JSON.stringify(output).length / 4)),
    };
    usageRecords.push({ agentId: character.id, ...usage });
    return { output, usage };
  });
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: INPUT_COST_PER_TOKEN,
    outputCostPerToken: OUTPUT_COST_PER_TOKEN,
    maxInputTokens: 10_000,
    maxOutputTokens: 200,
  });
  const repository = new InMemorySimulationRepository<WorldState, WorldEvent>();
  const random = createSeededRandom(seed);
  let state: SimulationState = createSimulationState(initialWorld);

  for (let minute = 1; minute <= EPISODE_MINUTES; minute += 1) {
    clock.advanceMinute();
    currentMinute = minute;
    const directorBeat = officeScenario.directorBeats.find(
      (beat) => beat.minute === minute,
    );
    const intervention =
      minute === INTERVENTION_MINUTE
        ? {
            id: 'anonymous-launch-memo',
            minute,
            title: 'An anonymous memo arrives',
            prompt:
              'An anonymous memo claims the launch date was changed without approval; the power briefly fails, and a whiteboard and printer arrive.',
          }
        : undefined;
    if (directorBeat) {
      activeBeat = directorBeat;
      narrativeEvents.push({ ...directorBeat, kind: 'director' });
    }
    if (intervention) {
      activeBeat = intervention;
      narrativeEvents.push({ ...intervention, kind: 'audience' });
      const requestedChanges: SceneChange[] = [
        {
          type: 'add-object',
          object: {
            id: REQUESTED_OBJECT_IDS[0],
            kind: 'whiteboard',
            position: { x: 14, y: 2 },
          },
        },
        {
          type: 'add-object',
          object: {
            id: REQUESTED_OBJECT_IDS[1],
            kind: 'printer',
            position: { x: 15, y: 2 },
          },
        },
        { type: 'lighting', lighting: 'outage' },
      ];
      for (const change of requestedChanges) {
        const applied = applySceneChange(
          state.world,
          change,
          clock.now(),
          `${episodeId}-scene-${state.world.sequence + 1}`,
        );
        state = { ...state, world: applied.state };
        experimentEvents.push(applied.event);
        if (!(await repository.appendEvent(applied.event))) {
          throw new Error(
            `Office scene event ${applied.event.eventId} was not appended`,
          );
        }
      }
    }
    if (minute === INTERVENTION_MINUTE + 1) {
      const restored = applySceneChange(
        state.world,
        { type: 'lighting', lighting: 'normal' },
        clock.now(),
        `${episodeId}-scene-${state.world.sequence + 1}`,
      );
      state = { ...state, world: restored.state };
      experimentEvents.push(restored.event);
      lightingRestoredCommitted = true;
      if (!(await repository.appendEvent(restored.event))) {
        throw new Error(
          `Office scene event ${restored.event.eventId} was not appended`,
        );
      }
    }

    const { step, decision } = await stepWithAgent(state, {
      clock,
      random,
      provider: fakeProvider,
      budget,
      timeoutMs: 100,
      cooldownMs: 60_000,
    });
    if (!step.result?.ok || !decision || decision.reason !== 'accepted') {
      throw new Error(
        `Office experiment failed at minute ${minute}: ${decision?.reason ?? 'no decision'}`,
      );
    }
    if (!(await repository.appendEvent(step.result.event))) {
      throw new Error(
        `Office event ${step.result.event.eventId} was not appended`,
      );
    }
    experimentEvents.push(step.result.event);
    state = step.state;
    if (minute % 15 === 0 && minute < EPISODE_MINUTES) {
      await repository.saveCheckpoint({
        version: 1,
        episodeId,
        sequence: state.world.sequence,
        capturedAt: state.world.updatedAt,
        state: state.world,
      });
    }
  }

  const replayedWorld = await restoreFromRepository(
    repository,
    episodeId,
    initialWorld,
    replayWorldEvents,
  );
  if (!isDeepStrictEqual(replayedWorld, state.world)) {
    throw new Error('Persisted office replay does not restore the final world');
  }

  const replay: OfficeReplay = {
    version: 1,
    scenarioId: officeScenario.id,
    seed,
    durationMinutes: EPISODE_MINUTES,
    initialWorld,
    narrativeEvents,
    events: experimentEvents,
  };
  return {
    replay,
    report: makeReport(
      seed,
      replay.events,
      narrativeEvents,
      usageRecords,
      initialWorld,
      4,
      REQUESTED_OBJECT_IDS,
      isDeepStrictEqual(replayedWorld, state.world),
    ),
    finalWorld: state.world,
    replayedWorld,
  };
}

export async function evaluateOfficeReproducibility(
  seed: number,
  runs = 2,
): Promise<OfficeReproducibilityResult> {
  if (!Number.isSafeInteger(runs) || runs < 2) {
    throw new RangeError(
      'Reproducibility evaluation requires at least two runs',
    );
  }
  const results: OfficeExperimentResult[] = [];
  for (let run = 0; run < runs; run += 1) {
    results.push(await runOfficeExperiment(seed));
  }
  const baseline = results[0];
  if (!baseline) throw new Error('Reproducibility baseline is missing');
  return {
    seed,
    runs,
    identicalReplays: results.every((result) =>
      isDeepStrictEqual(result.replay, baseline.replay),
    ),
    identicalReports: results.every((result) =>
      isDeepStrictEqual(result.report, baseline.report),
    ),
  };
}

function parseCliArguments(args: string[]) {
  if (args[0] === '--') args = args.slice(1);
  let seed = 42;
  let outputDirectory = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../.artifacts/office-experiments',
  );
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--seed') {
      const value = args[index + 1];
      if (!value || !/^-?\d+$/.test(value)) {
        throw new Error('--seed requires an integer');
      }
      seed = Number(value);
      index += 1;
    } else if (argument === '--output-dir') {
      const value = args[index + 1];
      if (!value) throw new Error('--output-dir requires a path');
      outputDirectory = resolve(value);
      index += 1;
    } else {
      throw new Error(`Unknown option: ${argument}`);
    }
  }
  if (!Number.isSafeInteger(seed)) {
    throw new RangeError('--seed must be a safe integer');
  }
  return { seed, outputDirectory };
}

async function main(args: string[]) {
  const { seed, outputDirectory } = parseCliArguments(args);
  const { replay, report } = await runOfficeExperiment(seed);
  await mkdir(outputDirectory, { recursive: true });
  await Promise.all([
    writeFile(
      resolve(outputDirectory, `office-seed-${seed}-replay.json`),
      `${JSON.stringify(replay, null, 2)}\n`,
      'utf8',
    ),
    writeFile(
      resolve(outputDirectory, `office-seed-${seed}-report.json`),
      `${JSON.stringify(report, null, 2)}\n`,
      'utf8',
    ),
  ]);
  console.log(
    JSON.stringify(
      {
        episodeId: report.episodeId,
        seed,
        events: report.eventCount,
        coherenceScore: report.coherence.score,
        inputTokens: report.tokenUsage.inputTokens,
        outputTokens: report.tokenUsage.outputTokens,
        estimatedCost: report.tokenUsage.estimatedCost,
        outputDirectory,
      },
      null,
      2,
    ),
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : undefined;
if (invokedPath === import.meta.url) {
  await main(process.argv.slice(2));
}
