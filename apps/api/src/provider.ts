import { DailyBudget } from '@five-people/agent-engine';
import {
  createOpenAICompatibleProvider,
  createOpenAIJsonProvider,
  createScriptedFakeProvider,
  type DecisionProvider,
} from '@five-people/ai-provider';
import { ROOT_SUGGESTION_PREFIX } from '@five-people/world-engine';
import { createLiveDiagnostics, type LiveDiagnostics } from './diagnostics.ts';
import {
  createPublicReflectionProvider,
  type ReflectionProvider,
} from './reflections.ts';

const GEMINI_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

export function createLiveProvider(
  env: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
  diagnostics = createLiveDiagnostics(),
  clock = { now: () => new Date() },
): {
  kind: 'fake' | 'gemini';
  diagnostics: LiveDiagnostics;
  provider: DecisionProvider;
  budget: DailyBudget;
  timeoutMs: number;
  tickMs: number;
  reflectionProvider?: ReflectionProvider;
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
          action: context.self.private.memories
            .at(-1)
            ?.content.startsWith(ROOT_SUGGESTION_PREFIX)
            ? { type: 'REACT', reaction: 'surprised' }
            : context.sequence % 3 === 0
              ? {
                  type: 'MOVE_TO',
                  position: {
                    x: context.self.position.x,
                    y: context.self.position.y === 1 ? 2 : 1,
                  },
                }
              : { type: 'SPEAK', text: lines[context.sequence % lines.length] },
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
      tickMs: 3000,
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
  const positive = (name: string) => {
    const value = Number(required(name));
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`${name} must be a positive number`);
    }
    return value;
  };
  const apiKey = required('GEMINI_API_KEY');
  const model = required('GEMINI_MODEL');
  const dailyLimit = positive('LIVE_AI_DAILY_BUDGET_USD');
  const inputCostPerToken = positive('LIVE_AI_INPUT_USD_PER_MILLION') / 1e6;
  const outputCostPerToken = positive('LIVE_AI_OUTPUT_USD_PER_MILLION') / 1e6;
  const maxInputTokens = 16_000;
  const maxOutputTokens = 1024;
  if (
    maxInputTokens * inputCostPerToken + maxOutputTokens * outputCostPerToken >
    dailyLimit
  ) {
    throw new Error(
      'LIVE_AI_DAILY_BUDGET_USD is too small for one reservation',
    );
  }
  diagnostics.started('gemini', model, apiKey);
  const budget = new DailyBudget({
    dailyLimit,
    inputCostPerToken,
    outputCostPerToken,
    maxInputTokens,
    maxOutputTokens,
  });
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
    budget,
    reflectionProvider: createPublicReflectionProvider({
      request: reflectionClient.request,
      budget,
      clock,
      timeoutMs: 30_000,
    }),
    timeoutMs: 30_000,
    tickMs: 20_000,
  };
}
