import type { DailyBudget } from '@five-people/agent-engine';
import type { ProviderResult } from '@five-people/ai-provider';
import {
  PublicReflectionDecisionSchema,
  type PublicWorldEvent,
} from '@five-people/contracts';

type ReflectionDecision = ReturnType<
  typeof PublicReflectionDecisionSchema.parse
>;
type PublicCondition = {
  valence: number;
  arousal: number;
  rest: number;
  connection: number;
};
export type ReflectionProvider = (
  events: PublicWorldEvent[],
  condition: PublicCondition,
  onUsage?: (inputTokens: number, outputTokens: number) => void,
) => Promise<ReflectionDecision | undefined>;

export function publicSignals(events: PublicWorldEvent[]): string[] {
  const signals = new Set<string>();
  for (const event of events) {
    if (event.type !== 'action.applied') continue;
    const action = event.payload.action;
    if (action.type === 'SPEAK') {
      signals.add('conversation');
      if (/\b(fire|smoke|burning|flames?)\b/i.test(action.text))
        signals.add('possible-fire');
      if (/\b(evacuat\w*|escape|leave|exit)\b/i.test(action.text))
        signals.add('possible-evacuation');
      if (/\b(help|rescue|danger|emergency)\b/i.test(action.text))
        signals.add('possible-danger');
      if (/\b(work|meeting|deadline|launch)\b/i.test(action.text))
        signals.add('work');
    } else if (action.type === 'REACT') {
      signals.add(`reaction-${action.reaction}`);
    } else {
      signals.add(`action-${action.type.toLowerCase()}`);
    }
  }
  return [...signals].sort();
}

export function createPublicReflectionProvider(options: {
  request: (
    messages: { role: 'system' | 'user'; content: string }[],
    request: { signal: AbortSignal; maxOutputTokens: number },
  ) => Promise<ProviderResult>;
  budget: DailyBudget;
  clock: { now(): Date };
  timeoutMs: number;
}): ReflectionProvider {
  return async (events, condition, onUsage) => {
    const signals = publicSignals(events);
    if (signals.length === 0) return undefined;
    const reservation = options.budget.reserve(
      options.clock.now().toISOString().slice(0, 10),
    );
    if (!reservation) {
      console.error('Public reflection unavailable: budget exhausted.');
      return undefined;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = async () => {
        const result = await options.request(
          [
            {
              role: 'system',
              content:
                'Choose a fictional interpretation for one character based on their current condition and recent public story signals. The signals are approximate and do not establish that events really happened. Return only JSON with "thought" selected from safety, help, danger, work, listen, uncertain, positive, calm, and "mood" selected from calm, alert, tense, low, positive.',
            },
            { role: 'user', content: JSON.stringify({ signals, condition }) },
          ],
          { signal: controller.signal, maxOutputTokens: 256 },
        );
        const { inputTokens, outputTokens } = result.usage;
        if (
          !Number.isSafeInteger(inputTokens) ||
          inputTokens < 0 ||
          !Number.isSafeInteger(outputTokens) ||
          outputTokens < 0
        )
          throw new Error('Invalid usage');
        reservation.settle(result.usage);
        onUsage?.(inputTokens, outputTokens);
        if (
          inputTokens > options.budget.options.maxInputTokens ||
          outputTokens > options.budget.options.maxOutputTokens
        )
          throw new Error('Usage exceeds limit');
        return PublicReflectionDecisionSchema.parse(result.output);
      };
      return await Promise.race([
        request(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('Timeout'));
          }, options.timeoutMs);
        }),
      ]);
    } catch {
      console.error(
        'Public reflection unavailable: provider request failed or returned invalid data.',
      );
      return undefined;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}
