import { DailyBudget } from '@five-people/agent-engine';
import {
  type AgentContext,
  createOpenAICompatibleProvider,
  createOpenAIJsonProvider,
  createScriptedFakeProvider,
  type DecisionProvider,
} from '@five-people/ai-provider';
import type { AgentAction } from '@five-people/contracts';
import { ROOT_SUGGESTION_PREFIX } from '@five-people/world-engine';
import { createLiveDiagnostics, type LiveDiagnostics } from './diagnostics.ts';
import {
  createDirector,
  createFakeDirector,
  type DirectorProvider,
} from './director.ts';
import {
  createPublicReflectionProvider,
  type ReflectionProvider,
} from './reflections.ts';
import {
  createFakeSuggestionAssessor,
  createSuggestionAssessor,
  type SuggestionAssessor,
} from './suggestion-assessment.ts';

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
    maxOutputTokens: 1024,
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
  reflectionProvider?: ReflectionProvider;
  directorProvider: DirectorProvider;
  suggestionAssessor: SuggestionAssessor;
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
              ? {
                  type: 'SPEAK',
                  text: 'The lights are out. Let us stay together.',
                }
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
      directorProvider: createFakeDirector(),
      suggestionAssessor: createFakeSuggestionAssessor(),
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
    provider: createOpenAICompatibleProvider(providerOptions),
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
    budget,
    reflectionProvider: createPublicReflectionProvider({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
      apiKey,
    }),
    timeoutMs: 30_000,
    tickMs: liveTickMs(env),
  };
}
