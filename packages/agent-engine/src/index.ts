import type {
  AgentContext,
  DecisionProvider,
  TokenUsage,
} from '@five-people/ai-provider';
import type { AgentAction, WorldState } from '@five-people/contracts';
import {
  AgentActionSchema,
  toPrivateSnapshot,
  toPublicSnapshot,
  WorldStateSchema,
} from '@five-people/contracts';
import type {
  Clock,
  RandomSource,
  SimulationState,
  SimulationStepResult,
} from '@five-people/world-engine';
import {
  ROOT_SUGGESTION_PREFIX,
  reduceWorld,
  stepSimulationAsync,
} from '@five-people/world-engine';

const FALLBACK: AgentAction = { type: 'WAIT', seconds: 20 };
const PERCEPTION_RADIUS = 5;

export function buildAgentContext(
  world: WorldState,
  agentId: string,
  options?: { includeRootInterventions?: boolean },
): AgentContext {
  const publicWorld = toPublicSnapshot(world);
  const privateAgent = toPrivateSnapshot(world, agentId).agent;
  if (options?.includeRootInterventions === false) {
    privateAgent.private.memories = privateAgent.private.memories.filter(
      (memory) => !memory.content.startsWith(ROOT_SUGGESTION_PREFIX),
    );
  }
  const self = publicWorld.agents.find((agent) => agent.id === agentId);
  if (!self) throw new Error('Agent does not exist in this world');
  const nearby = (position: { x: number; y: number }) =>
    Math.abs(position.x - self.position.x) +
      Math.abs(position.y - self.position.y) <=
    PERCEPTION_RADIUS;
  return {
    episodeId: publicWorld.episodeId,
    sequence: publicWorld.sequence,
    map: publicWorld.map,
    self: {
      ...self,
      ...(self.condition
        ? {
            condition: {
              mood: self.condition.mood,
              needs: self.condition.needs,
              personality: self.condition.personality,
            },
          }
        : {}),
      private: privateAgent.private,
    },
    agents: publicWorld.agents
      .filter((agent) => agent.id !== agentId && nearby(agent.position))
      .map(({ id, name, position, status }) => ({
        id,
        name,
        position,
        status,
      })),
    objects: publicWorld.objects.filter((object) => nearby(object.position)),
  };
}

export interface BudgetOptions {
  dailyLimit: number;
  inputCostPerToken: number;
  outputCostPerToken: number;
  maxInputTokens: number;
  maxOutputTokens: number;
}

export class DailyBudget {
  private readonly spent = new Map<string, number>();
  readonly options: Readonly<BudgetOptions>;

  constructor(options: BudgetOptions) {
    if (
      ![
        options.dailyLimit,
        options.inputCostPerToken,
        options.outputCostPerToken,
      ].every((value) => Number.isFinite(value) && value >= 0) ||
      !Number.isSafeInteger(options.maxInputTokens) ||
      options.maxInputTokens < 1 ||
      !Number.isSafeInteger(options.maxOutputTokens) ||
      options.maxOutputTokens < 1
    ) {
      throw new RangeError('Invalid budget configuration');
    }
    this.options = Object.freeze({ ...options });
  }

  total(day: string): number {
    return this.spent.get(day) ?? 0;
  }

  reserve(day: string): { settle: (usage: TokenUsage) => void } | undefined {
    const maximum =
      this.options.maxInputTokens * this.options.inputCostPerToken +
      this.options.maxOutputTokens * this.options.outputCostPerToken;
    if (
      !Number.isFinite(maximum) ||
      this.total(day) + maximum > this.options.dailyLimit
    ) {
      return undefined;
    }
    this.spent.set(day, this.total(day) + maximum);
    let settled = false;
    return {
      settle: (usage) => {
        if (settled) throw new Error('Budget reservation already settled');
        settled = true;
        const actual =
          usage.inputTokens * this.options.inputCostPerToken +
          usage.outputTokens * this.options.outputCostPerToken;
        this.spent.set(day, this.total(day) - maximum + actual);
      },
    };
  }
}

export type DecisionReason =
  | 'accepted'
  | 'budget'
  | 'context-too-large'
  | 'timeout'
  | 'provider-error'
  | 'invalid-usage'
  | 'invalid-output'
  | 'invalid-action'
  | 'private-suggestion';

export interface DecisionResult {
  action: AgentAction;
  reason: DecisionReason;
  detail?: string;
}

export type DecisionTrace =
  | { kind: 'provider-started'; agentId: string; suggestionsInContext: number }
  | {
      kind: 'provider-usage';
      agentId: string;
      inputTokens: number;
      outputTokens: number;
      estimatedCost: number;
    }
  | {
      kind: 'decision-finished';
      agentId: string;
      reason: DecisionReason;
      detail?: string;
      actionType: AgentAction['type'];
    };

const actionFields = new Set([
  'type',
  'position',
  'x',
  'y',
  'text',
  'targetAgentId',
  'objectId',
  'seconds',
  'reaction',
]);

const worldRuleDetails = new Set([
  'Target position must be within the map',
  'Target position is occupied by another agent',
  'WHISPER requires another agent and text between 1 and 500 characters',
  'Object target does not exist in this world',
  'SIT requires a chair or bed target',
  'Object must be within one tile to interact',
  'Seat is occupied by another agent',
  'SLEEP requires a bed within one tile',
]);

export function validateAgentAction(
  world: WorldState,
  agentId: string,
  action: AgentAction,
  now: Date,
): DecisionResult {
  const fallback = (
    reason: DecisionReason,
    detail?: string,
  ): DecisionResult => ({
    action: { ...FALLBACK },
    reason,
    ...(detail === undefined ? {} : { detail }),
  });
  if (action.type === 'SPEAK') {
    const normalize = (text: string) =>
      text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
    const speech = normalize(action.text);
    const memories = world.agents.find((agent) => agent.id === agentId)?.private
      .memories;
    if (
      memories?.some((memory) => {
        if (!memory.content.startsWith(ROOT_SUGGESTION_PREFIX)) return false;
        const suggestion = normalize(
          memory.content.slice(ROOT_SUGGESTION_PREFIX.length),
        );
        return suggestion.length > 0 && speech.includes(suggestion);
      })
    ) {
      return fallback('private-suggestion');
    }
  }
  const checked = reduceWorld(world, { agentId, action }, now);
  if (!checked.ok) {
    const rule = worldRuleDetails.has(checked.reason)
      ? checked.reason
      : 'World validation failed';
    return fallback('invalid-action', `${action.type}: ${rule}`);
  }
  return { action, reason: 'accepted' };
}

export async function decideAgentAction(
  worldInput: WorldState,
  agentId: string,
  dependencies: {
    provider: DecisionProvider;
    budget: DailyBudget;
    clock: Clock;
    timeoutMs: number;
    includeRootInterventions?: boolean;
    onDecisionTrace?: (trace: DecisionTrace) => void;
  },
): Promise<DecisionResult> {
  const world = WorldStateSchema.parse(worldInput);
  const context = buildAgentContext(world, agentId, dependencies);
  const now = dependencies.clock.now();
  if (
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime()) ||
    now.getTime() < Date.parse(world.updatedAt)
  ) {
    throw new TypeError(
      'Clock must return a valid time at or after the world state',
    );
  }
  if (
    !Number.isSafeInteger(dependencies.timeoutMs) ||
    dependencies.timeoutMs < 1
  ) {
    throw new RangeError('Timeout must be a positive integer');
  }
  const fallback = (
    reason: DecisionReason,
    detail?: string,
  ): DecisionResult => ({
    action: { ...FALLBACK },
    reason,
    ...(detail === undefined ? {} : { detail }),
  });
  // Reserve space for the request envelope and instruction text as well as context.
  const contextSize = () =>
    new TextEncoder().encode(JSON.stringify(JSON.stringify(context))).length +
    4096;
  const recentSuggestion = context.self.private.memories
    .slice()
    .reverse()
    .find((memory) => memory.content.startsWith(ROOT_SUGGESTION_PREFIX));
  while (
    contextSize() > dependencies.budget.options.maxInputTokens &&
    context.self.private.memories.length > 0
  ) {
    const removable = context.self.private.memories.findIndex(
      (memory) => memory !== recentSuggestion,
    );
    context.self.private.memories.splice(removable < 0 ? 0 : removable, 1);
  }
  if (contextSize() > dependencies.budget.options.maxInputTokens) {
    return fallback('context-too-large');
  }
  const reservation = dependencies.budget.reserve(
    now.toISOString().slice(0, 10),
  );
  if (!reservation) return fallback('budget');

  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error('Provider timed out'));
      }, dependencies.timeoutMs);
    });
    dependencies.onDecisionTrace?.({
      kind: 'provider-started',
      agentId,
      suggestionsInContext: context.self.private.memories.filter((memory) =>
        memory.content.startsWith(ROOT_SUGGESTION_PREFIX),
      ).length,
    });
    const result = await Promise.race([
      dependencies.provider.decide(context, {
        signal: controller.signal,
        maxOutputTokens: dependencies.budget.options.maxOutputTokens,
      }),
      timeout,
    ]);
    const usage = result?.usage;
    if (
      !usage ||
      !Number.isSafeInteger(usage.inputTokens) ||
      usage.inputTokens < 0 ||
      !Number.isSafeInteger(usage.outputTokens) ||
      usage.outputTokens < 0
    ) {
      return fallback('invalid-usage');
    }
    reservation.settle(usage);
    if (
      usage.inputTokens > dependencies.budget.options.maxInputTokens ||
      usage.outputTokens > dependencies.budget.options.maxOutputTokens
    )
      return fallback('invalid-usage');
    dependencies.onDecisionTrace?.({
      kind: 'provider-usage',
      agentId,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      estimatedCost:
        usage.inputTokens * dependencies.budget.options.inputCostPerToken +
        usage.outputTokens * dependencies.budget.options.outputCostPerToken,
    });
    if (
      typeof result.output !== 'object' ||
      result.output === null ||
      Array.isArray(result.output)
    ) {
      return fallback('invalid-output', 'Response must be a JSON object');
    }
    const output = result.output as Record<string, unknown>;
    if (Object.keys(output).length !== 1 || !('action' in output))
      return fallback(
        'invalid-output',
        'Response must contain only an action field',
      );
    const action = AgentActionSchema.safeParse(output.action);
    if (!action.success) {
      const issue = action.error.issues[0];
      if (!issue)
        return fallback('invalid-output', 'Action schema validation failed');
      const path = issue.path
        .filter(
          (part): part is string =>
            typeof part === 'string' && actionFields.has(part),
        )
        .join('.');
      return fallback(
        'invalid-output',
        `Action schema error: ${issue.code}${path ? ` at ${path}` : ''}`,
      );
    }
    return validateAgentAction(world, agentId, action.data, now);
  } catch {
    return fallback(timedOut ? 'timeout' : 'provider-error');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function stepWithAgent(
  state: SimulationState,
  dependencies: {
    clock: Clock;
    random: RandomSource;
    provider: DecisionProvider;
    budget: DailyBudget;
    timeoutMs: number;
    includeRootInterventions?: boolean;
    onDecisionTrace?: (trace: DecisionTrace) => void;
    cooldownMs?: number;
    sleepCooldownMs?: number;
  },
): Promise<{ step: SimulationStepResult; decision?: DecisionResult }> {
  let decision: DecisionResult | undefined;
  const step = await stepSimulationAsync(state, {
    clock: dependencies.clock,
    random: dependencies.random,
    ...(dependencies.cooldownMs === undefined
      ? {}
      : { cooldownMs: dependencies.cooldownMs }),
    ...(dependencies.sleepCooldownMs === undefined
      ? {}
      : { sleepCooldownMs: dependencies.sleepCooldownMs }),
    async decide(agent, world) {
      decision = await decideAgentAction(world, agent.id, dependencies);
      dependencies.onDecisionTrace?.({
        kind: 'decision-finished',
        agentId: agent.id,
        reason: decision.reason,
        ...(decision.detail ? { detail: decision.detail } : {}),
        actionType: decision.action.type,
      });
      return decision.action;
    },
  });
  return decision ? { step, decision } : { step };
}
