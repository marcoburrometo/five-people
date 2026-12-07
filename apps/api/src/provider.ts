import { DailyBudget } from '@five-people/agent-engine';
import {
  type AgentContext,
  createOpenAICompatibleProvider,
  createOpenAIJsonProvider,
  createQuietSkipProvider,
  createScriptedFakeProvider,
  type DecisionProvider,
} from '@five-people/ai-provider';
import type { AgentAction } from '@five-people/contracts';
import { ROOT_SUGGESTION_PREFIX } from '@five-people/world-engine';
import {
  type CastProfileProvider,
  createCastProfileProvider,
} from './cast-profiles.ts';
import { createLiveDiagnostics, type LiveDiagnostics } from './diagnostics.ts';
import {
  createDirector,
  createFakeDirector,
  type DirectorProvider,
} from './director.ts';
import {
  createOfficeSetupProvider,
  type OfficeSetupProvider,
} from './office-setup.ts';
import {
  createEpisodeRecapProvider,
  createTemplateRecapProvider,
  type RecapProvider,
} from './recaps.ts';
import {
  createPublicReflectionProvider,
  type ReflectionProvider,
} from './reflections.ts';
import {
  createFakeSuggestionAssessor,
  createSuggestionAssessor,
  type SuggestionAssessor,
} from './suggestion-assessment.ts';
import type { SuggestionModerator } from './suggestion-moderation.ts';
import { createSuggestionModerator } from './suggestion-moderation.ts';
import {
  createFakeSuggestionPlanner,
  createSuggestionPlanner,
  type SuggestionPlanner,
} from './suggestion-plan.ts';

const GEMINI_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

// Interval between live simulation ticks (one agent decision per tick).
// Bounded so a typo cannot melt the provider budget or freeze the room.
function liveTickMs(env: NodeJS.ProcessEnv): number {
  const raw = env.LIVE_TICK_MS?.trim();
  if (!raw) return 4000;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 250 || value > 300_000) {
    throw new Error(
      'LIVE_TICK_MS must be an integer number of milliseconds between 250 and 300000',
    );
  }
  return value;
}

// Interval between ticks while no viewer is connected; 0 pauses the room.
function liveIdleTickMs(env: NodeJS.ProcessEnv): number {
  const raw = env.LIVE_IDLE_TICK_MS?.trim();
  if (!raw) return 600_000;
  const value = Number(raw);
  if (
    !Number.isSafeInteger(value) ||
    (value !== 0 && (value < 1000 || value > 86_400_000))
  ) {
    throw new Error(
      'LIVE_IDLE_TICK_MS must be 0 or an integer number of milliseconds between 1000 and 86400000',
    );
  }
  return value;
}

function optionalInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 16 || value > 8192) {
    throw new Error(`${name} must be an integer between 16 and 8192`);
  }
  return value;
}

export function createGeminiBudget(env: NodeJS.ProcessEnv): DailyBudget {
  const positive = (name: string) => {
    const raw = env[name]?.trim();
    const value = Number(raw);
    if (!raw || !Number.isFinite(value) || value <= 0)
      throw new Error(`${name} must be a positive number`);
    return value;
  };
  const options = {
    dailyLimit: positive('LIVE_AI_DAILY_BUDGET_USD'),
    inputCostPerToken: positive('LIVE_AI_INPUT_USD_PER_MILLION') / 1e6,
    outputCostPerToken: positive('LIVE_AI_OUTPUT_USD_PER_MILLION') / 1e6,
    maxInputTokens: 16_000,
    maxOutputTokens: optionalInteger(env, 'LIVE_AI_MAX_OUTPUT_TOKENS', 1024),
  };
  if (
    options.maxInputTokens * options.inputCostPerToken +
      options.maxOutputTokens * options.outputCostPerToken >
    options.dailyLimit
  )
    throw new Error(
      'LIVE_AI_DAILY_BUDGET_USD is too small for one reservation',
    );
  return new DailyBudget(options);
}

function fakeFireAction(context: AgentContext): AgentAction {
  const fire = context.environment?.fire;
  if (!fire) throw new Error('Fire context is missing');
  const { position } = context.self;
  const distance = (point: { x: number; y: number }) =>
    Math.abs(point.x - fire.x) + Math.abs(point.y - fire.y);
  const extinguisher = context.objects.find(
    (object) =>
      object.kind === 'extinguisher' &&
      Math.abs(object.position.x - position.x) +
        Math.abs(object.position.y - position.y) <=
        3,
  );
  if (extinguisher && distance(position) <= 3)
    return { type: 'USE_OBJECT', objectId: extinguisher.id };
  if (distance(position) <= 3) {
    const destinations = [
      { x: position.x - 1, y: position.y },
      { x: position.x + 1, y: position.y },
      { x: position.x, y: position.y - 1 },
      { x: position.x, y: position.y + 1 },
    ];
    const safe = destinations.find(
      (point) =>
        point.x >= 0 &&
        point.y >= 0 &&
        point.x < context.map.width &&
        point.y < context.map.height &&
        distance(point) > distance(position) &&
        !context.agents.some(
          (agent) =>
            agent.position.x === point.x && agent.position.y === point.y,
        ) &&
        !context.objects.some(
          (object) =>
            object.position.x === point.x && object.position.y === point.y,
        ),
    );
    if (safe) return { type: 'MOVE_TO', position: safe };
    return { type: 'REACT', reaction: 'surprised' };
  }
  return context.sequence % 2 === 0
    ? { type: 'SPEAK', text: 'We should move away from the fire.' }
    : { type: 'REACT', reaction: 'surprised' };
}

function fakeBackgroundAction(context: AgentContext): AgentAction {
  const influence = context.decisionGuidance?.backgroundInfluence;
  if (!influence) throw new Error('Background influence is missing');
  const use = (effect: string): AgentAction | undefined => {
    const object = context.objectAffordances?.find(
      (candidate) =>
        candidate.effect === effect &&
        candidate.actions.includes('USE_OBJECT') &&
        !context.decisionGuidance?.repeatedActions.some(
          (repeated) =>
            repeated.actionType === 'USE_OBJECT' &&
            repeated.target === candidate.objectId &&
            repeated.count > 1,
        ),
    );
    return object
      ? { type: 'USE_OBJECT', objectId: object.objectId }
      : undefined;
  };
  switch (influence.tendency) {
    case 'distracted':
      return context.sequence % 2 === 0
        ? { type: 'WAIT', seconds: 5 }
        : { type: 'SPEAK', text: 'Sorry, could you repeat that last part?' };
    case 'guarded':
      return {
        type: 'SPEAK',
        text: 'Can we check the details before agreeing?',
      };
    case 'driven':
      return (
        use('focus') ?? {
          type: 'SPEAK',
          text: 'I would rather tackle one concrete task at a time.',
        }
      );
    case 'sociable':
      return { type: 'SPEAK', text: 'Anyone feel like talking for a minute?' };
    case 'supportive':
      return { type: 'SPEAK', text: 'Does anyone need a hand?' };
    case 'reflective':
      return use('relax') ?? { type: 'WAIT', seconds: 5 };
    case 'playful':
      return (
        use('entertain') ?? {
          type: 'SPEAK',
          text: 'Any votes for a tiny break before the next spreadsheet?',
        }
      );
    case 'confident':
      return { type: 'REACT', reaction: 'happy' };
    case 'irritable':
      return {
        type: 'SPEAK',
        text: 'Give me a moment to collect my thoughts.',
      };
  }
}

export function createLiveProvider(
  env: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
  diagnostics = createLiveDiagnostics(console, {
    logInvalidOutput: ['1', 'true'].includes(
      env.LIVE_AI_LOG_INVALID_OUTPUT?.trim().toLowerCase() ?? '',
    ),
  }),
  clock = { now: () => new Date() },
): {
  kind: 'fake' | 'gemini';
  diagnostics: LiveDiagnostics;
  provider: DecisionProvider;
  budget: DailyBudget;
  timeoutMs: number;
  tickMs: number;
  idleTickMs: number;
  reflectionProvider?: ReflectionProvider;
  recapProvider: RecapProvider;
  directorProvider: DirectorProvider;
  suggestionAssessor: SuggestionAssessor;
  officeSetupProvider: OfficeSetupProvider;
  castProfileProvider: CastProfileProvider;
  suggestionPlanner: SuggestionPlanner;
  planSpeechModerator?: SuggestionModerator;
} {
  const kind = env.LIVE_AI_PROVIDER ?? 'fake';
  if (kind === 'fake') {
    diagnostics.started('fake');
    const lines = [
      'We should review the launch plan together.',
      'Does anyone have an update for the meeting?',
      'Let us make sure the numbers are correct.',
      'I have a question about the deadline.',
      'We can work this out as a team.',
    ];
    return {
      kind,
      diagnostics,
      provider: createScriptedFakeProvider((context) => ({
        output: {
          action: context.environment?.fire
            ? fakeFireAction(context)
            : context.environment?.lighting === 'outage'
              ? (() => {
                  const breaker = context.objects.find(
                    (object) => object.kind === 'power-switch',
                  );
                  return breaker
                    ? { type: 'USE_OBJECT' as const, objectId: breaker.id }
                    : {
                        type: 'SPEAK' as const,
                        text: 'The lights are out. We need to find the power switch.',
                      };
                })()
              : context.self.private.memories
                    .at(-1)
                    ?.content.startsWith(ROOT_SUGGESTION_PREFIX)
                ? (() => {
                    const suggestion =
                      context.self.private.memories
                        .at(-1)
                        ?.content.slice(ROOT_SUGGESTION_PREFIX.length)
                        .toLowerCase() ?? '';
                    return /\b(undress|undressing|take off|changing clothes)\b/.test(
                      suggestion,
                    )
                      ? {
                          type: 'SPEAK',
                          text: 'I’ll step away and handle this privately.',
                        }
                      : {
                          type: 'SPEAK',
                          text: 'I heard the suggestion, and I’ll respond on my own terms.',
                        };
                  })()
                : context.decisionGuidance?.backgroundInfluence
                  ? fakeBackgroundAction(context)
                  : context.sequence % 3 === 0
                    ? {
                        type: 'MOVE_TO',
                        position: {
                          x: context.self.position.x,
                          y: context.self.position.y === 1 ? 2 : 1,
                        },
                      }
                    : {
                        type: 'SPEAK',
                        text: lines[context.sequence % lines.length],
                      },
        },
        usage: { inputTokens: 0, outputTokens: 0 },
      })),
      budget: new DailyBudget({
        dailyLimit: 1,
        inputCostPerToken: 0,
        outputCostPerToken: 0,
        maxInputTokens: 100_000,
        maxOutputTokens: 200,
      }),
      timeoutMs: 2000,
      tickMs: liveTickMs(env),
      idleTickMs: liveIdleTickMs(env),
      recapProvider: createTemplateRecapProvider(),
      directorProvider: createFakeDirector(),
      suggestionAssessor: createFakeSuggestionAssessor(),
      suggestionPlanner: createFakeSuggestionPlanner(),
      officeSetupProvider: async () => {
        throw new Error('Office setup generation is unavailable with fake AI');
      },
      castProfileProvider: async () => {
        throw new Error('Cast profile generation is unavailable with fake AI');
      },
    };
  }
  if (kind !== 'gemini') {
    throw new Error('LIVE_AI_PROVIDER must be fake or gemini');
  }
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is required for Gemini`);
    return value;
  };
  const apiKey = required('GEMINI_API_KEY');
  const model = required('GEMINI_MODEL');
  diagnostics.started('gemini', model, apiKey);
  const budget = createGeminiBudget(env);
  const skipQuiet = ['1', 'true'].includes(
    env.LIVE_AI_SKIP_QUIET?.trim().toLowerCase() ?? '',
  );
  const providerOptions = {
    endpoint: GEMINI_ENDPOINT,
    apiKey,
    model,
    reasoningEffort: 'minimal' as const,
    async fetch(url: string | URL | Request, init?: RequestInit) {
      const response = await send(url, init);
      diagnostics.httpStatus(response.status);
      return response;
    },
  };
  const reflectionClient = createOpenAIJsonProvider(providerOptions);
  return {
    kind,
    diagnostics,
    provider: skipQuiet
      ? createQuietSkipProvider(createOpenAICompatibleProvider(providerOptions))
      : createOpenAICompatibleProvider(providerOptions),
    directorProvider: createDirector({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
    }),
    suggestionAssessor: createSuggestionAssessor({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
    }),
    suggestionPlanner: createSuggestionPlanner({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
    }),
    planSpeechModerator: createSuggestionModerator({ apiKey, model }, send, {
      budget,
      clock,
    }),
    officeSetupProvider: createOfficeSetupProvider({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
    }),
    castProfileProvider: createCastProfileProvider({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
    }),
    budget,
    recapProvider: createEpisodeRecapProvider({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
      apiKey,
    }),
    reflectionProvider: createPublicReflectionProvider({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
      apiKey,
    }),
    timeoutMs: 30_000,
    tickMs: liveTickMs(env),
    idleTickMs: liveIdleTickMs(env),
  };
}
