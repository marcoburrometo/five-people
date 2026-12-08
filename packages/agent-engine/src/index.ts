import type {
  AgentContext,
  DecisionProvider,
  TokenUsage,
} from '@five-people/ai-provider';
import type {
  AgentAction,
  AgentPrivateState,
  BackgroundInfluence,
  CharacterCondition,
  Environment,
  MapObject,
  ObjectEffect,
  Position,
  WorldState,
} from '@five-people/contracts';
import {
  AgentActionSchema,
  isObjectInRange,
  isSceneCharacterKind,
  isSittableObjectKind,
  isSleepableObjectKind,
  objectAffordance,
  socialInteractionRange,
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
  createKeyedRandom,
  INTERACTION_RANGE,
  ROOT_SUGGESTION_PREFIX,
  reduceWorld,
  stepSimulationAsync,
} from '@five-people/world-engine';

const FALLBACK: AgentAction = { type: 'WAIT', seconds: 20 };
const PERCEPTION_RADIUS = 5;

export interface RepeatedActionGuidance {
  actionType: string;
  target?: string;
  count: number;
  latestSequence?: number;
}

export interface AgentDecisionGuidance {
  goals: string[];
  traits: string[];
  condition?: CharacterCondition | undefined;
  repeatedActions: RepeatedActionGuidance[];
  backgroundInfluence?: BackgroundInfluence;
}

export type AgentAffordanceAction = 'USE_OBJECT' | 'SIT' | 'SLEEP';

export interface AgentObjectAffordance {
  objectId: string;
  actions: AgentAffordanceAction[];
  effect: ObjectEffect;
  requiresPower: boolean;
  inRange: boolean;
}

export interface AgentDecisionContext extends AgentContext {
  decisionGuidance: AgentDecisionGuidance;
  objectAffordances: AgentObjectAffordance[];
}

type PrivateMemory = AgentPrivateState['memories'][number];

const MEMORY_PROVENANCE_WEIGHT: Record<
  NonNullable<PrivateMemory['provenance']>,
  number
> = {
  'direct-observation': 8,
  'reported-speech': 0,
  'private-whisper': 1,
  'root-suggestion': 2,
  'authoritative-event': 10,
};

function actionSignature(memory: PrivateMemory, selfId: string) {
  try {
    const parsed: unknown = JSON.parse(memory.content);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('agentId' in parsed) ||
      parsed.agentId !== selfId ||
      !('action' in parsed) ||
      typeof parsed.action !== 'object' ||
      parsed.action === null ||
      !('type' in parsed.action) ||
      typeof parsed.action.type !== 'string'
    ) {
      return undefined;
    }
    const action = parsed.action;
    const target =
      'objectId' in action && typeof action.objectId === 'string'
        ? action.objectId
        : 'targetAgentId' in action && typeof action.targetAgentId === 'string'
          ? action.targetAgentId
          : undefined;
    return {
      actionType: action.type as string,
      ...(target ? { target } : {}),
      ...(memory.sourceSequence === undefined
        ? {}
        : { latestSequence: memory.sourceSequence }),
    };
  } catch {
    return undefined;
  }
}

function buildDecisionGuidance(
  selfId: string,
  privateState: AgentPrivateState,
  condition: CharacterCondition | undefined,
  backgroundInfluence: BackgroundInfluence | undefined,
): AgentDecisionGuidance {
  const recent = privateState.memories
    .map((memory) => ({ memory, signature: actionSignature(memory, selfId) }))
    .filter(
      (
        entry,
      ): entry is {
        memory: PrivateMemory;
        signature: NonNullable<ReturnType<typeof actionSignature>>;
      } => entry.signature !== undefined,
    )
    .slice(-20);
  const repeated = new Map<
    string,
    RepeatedActionGuidance & { lastSeen: number }
  >();
  for (const [index, { signature }] of recent.entries()) {
    const key = `${signature.actionType}\u0000${signature.target ?? ''}`;
    const previous = repeated.get(key);
    repeated.set(key, {
      actionType: signature.actionType,
      ...(signature.target ? { target: signature.target } : {}),
      count: (previous?.count ?? 0) + 1,
      ...(signature.latestSequence === undefined
        ? previous?.latestSequence === undefined
          ? {}
          : { latestSequence: previous.latestSequence }
        : { latestSequence: signature.latestSequence }),
      lastSeen: index,
    });
  }
  return {
    goals: privateState.goals.slice(0, 5).map((goal) => goal.slice(0, 160)),
    traits: (privateState.setup?.traits ?? privateState.narrative?.traits ?? [])
      .slice(0, 5)
      .map((trait) => trait.slice(0, 120)),
    ...(condition ? { condition } : {}),
    ...(backgroundInfluence ? { backgroundInfluence } : {}),
    repeatedActions: [...repeated.values()]
      .filter((action) => action.count > 1)
      .sort((left, right) => right.lastSeen - left.lastSeen)
      .slice(0, 3)
      .map(({ lastSeen: _lastSeen, ...action }) => action),
  };
}

function buildObjectAffordances(
  visibleObjects: MapObject[],
  position: Position,
  environment: Environment | undefined,
): AgentObjectAffordance[] {
  return visibleObjects
    .filter((object) => !isSceneCharacterKind(object.kind))
    .map((object) => {
      const { effect, requiresPower } = objectAffordance(object.kind);
      const actions: AgentAffordanceAction[] = [];
      if (!(requiresPower && environment?.lighting === 'outage')) {
        actions.push('USE_OBJECT');
      }
      if (isSittableObjectKind(object.kind)) actions.push('SIT');
      if (isSleepableObjectKind(object.kind)) actions.push('SLEEP');
      return {
        objectId: object.id,
        actions,
        effect,
        requiresPower,
        inRange: isObjectInRange(position, object.position),
      };
    });
}

function memoryTerms(value: string): Set<string> {
  return new Set(
    value
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu) ?? [],
  );
}

function memoryRelevance(
  memory: PrivateMemory,
  index: number,
  total: number,
  goals: string[],
  repeatedActions: RepeatedActionGuidance[],
): number {
  const content = memory.content.toLowerCase();
  const contentTerms = memoryTerms(memory.content);
  const goalTerms = new Set(goals.flatMap((goal) => [...memoryTerms(goal)]));
  const overlap = [...goalTerms].filter((term) =>
    contentTerms.has(term),
  ).length;
  const repeatedCue = repeatedActions.some(
    (action) =>
      content.includes(action.actionType.toLowerCase()) ||
      (action.target && content.includes(action.target.toLowerCase())),
  );
  return (
    (index + 1) * (20 / Math.max(total, 1)) +
    (memory.importance ?? 0) * 0.5 +
    Math.min(overlap, 3) * 15 +
    (memory.certainty ?? 0) * 5 +
    (memory.provenance ? MEMORY_PROVENANCE_WEIGHT[memory.provenance] : 0) +
    (repeatedCue ? 5 : 0)
  );
}

export const DEFAULT_MAX_CONTEXT_MEMORIES = 24;

function selectRelevantMemories(
  context: AgentDecisionContext,
  maxInputTokens: number,
  maxMemories: number,
): void {
  const original = context.self.private.memories;
  const recentSuggestion = original
    .map((memory, index) => ({ memory, index }))
    .reverse()
    .find(({ memory }) => memory.content.startsWith(ROOT_SUGGESTION_PREFIX));
  const recentSpeech = new Set(
    original
      .map((memory, index) => ({ memory, index }))
      .slice(-12)
      .filter(({ memory }) => memory.provenance === 'reported-speech')
      .slice(-4)
      .map(({ index }) => index),
  );
  const baseSize = () => {
    const memories = context.self.private.memories;
    context.self.private.memories = [];
    const size =
      new TextEncoder().encode(JSON.stringify(JSON.stringify(context))).length +
      4096;
    context.self.private.memories = memories;
    return size;
  };
  const size = () =>
    new TextEncoder().encode(JSON.stringify(JSON.stringify(context))).length +
    4096;
  const budgetLeft = maxInputTokens - baseSize();
  if (budgetLeft <= 0) {
    context.self.private.memories = [];
    return;
  }
  const selected = new Set<number>();
  const ranked = original
    .map((memory, index) => ({
      memory,
      index,
      score:
        memoryRelevance(
          memory,
          index,
          original.length,
          context.decisionGuidance.goals,
          context.decisionGuidance.repeatedActions,
        ) +
        (recentSuggestion?.index === index ? 1_000_000 : 0) +
        (recentSpeech.has(index) ? 10_000 : 0),
    }))
    .sort(
      (left, right) => right.score - left.score || right.index - left.index,
    );
  context.self.private.memories = [];
  const seenContent = new Set<string>();
  for (const { memory, index } of ranked) {
    if (selected.size >= maxMemories) break;
    // Identical repeated memories add tokens without adding information.
    if (seenContent.has(memory.content)) continue;
    context.self.private.memories = [...context.self.private.memories, memory];
    if (size() <= maxInputTokens) {
      selected.add(index);
      seenContent.add(memory.content);
    } else {
      context.self.private.memories.pop();
    }
  }
  context.self.private.memories = original.filter((_, index) =>
    selected.has(index),
  );
}

export function buildAgentContext(
  world: WorldState,
  agentId: string,
  options?: { includeRootInterventions?: boolean },
): AgentDecisionContext {
  const publicWorld = toPublicSnapshot(world);
  const privateAgent = toPrivateSnapshot(world, agentId).agent;
  if (options?.includeRootInterventions === false) {
    privateAgent.private.memories = privateAgent.private.memories.filter(
      (memory) => !memory.content.startsWith(ROOT_SUGGESTION_PREFIX),
    );
  }
  const self = publicWorld.agents.find((agent) => agent.id === agentId);
  if (!self) throw new Error('Agent does not exist in this world');
  const condition = self.condition
    ? {
        mood: self.condition.mood,
        needs: self.condition.needs,
        personality: self.condition.personality,
      }
    : undefined;
  const nearby = (position: { x: number; y: number }) =>
    Math.abs(position.x - self.position.x) +
      Math.abs(position.y - self.position.y) <=
    PERCEPTION_RADIUS;
  const visibleObjects = publicWorld.objects.filter((object) =>
    nearby(object.position),
  );
  const { backgroundInfluence, ...decisionPrivate } = privateAgent.private;
  const backgroundActive =
    backgroundInfluence !== undefined &&
    createKeyedRandom(
      JSON.stringify([
        'background-activation-v1',
        world.episodeId,
        agentId,
        backgroundInfluence.id,
        Math.floor(world.sequence / 16),
      ]),
    ).next() < 0.25;
  return {
    episodeId: publicWorld.episodeId,
    sequence: publicWorld.sequence,
    map: publicWorld.map,
    self: {
      ...self,
      ...(condition ? { condition } : {}),
      private: decisionPrivate,
    },
    decisionGuidance: buildDecisionGuidance(
      agentId,
      privateAgent.private,
      condition,
      backgroundActive ? backgroundInfluence : undefined,
    ),
    agents: publicWorld.agents
      .filter((agent) => agent.id !== agentId && nearby(agent.position))
      .map(({ id, name, position, status }) => ({
        id,
        name,
        position,
        status,
      })),
    objects: visibleObjects,
    objectAffordances: buildObjectAffordances(
      visibleObjects,
      self.position,
      publicWorld.environment,
    ),
    ...(publicWorld.environment
      ? { environment: publicWorld.environment }
      : {}),
    ...(publicWorld.scenarioState
      ? {
          scenarioState: publicWorld.scenarioState,
          scenarioRules: {
            'the-family':
              'Use scenario-chores to complete one remaining chore.',
            'the-party':
              'Use scenario-music to toggle music, scenario-refreshments to consume one serving, and scenario-supplies to prepare one serving, up to five.',
            'the-cabin':
              'Use scenario-heater to toggle heating; starting it consumes one fuel. Use scenario-fuel to transfer one fuel from the finite supply, up to three.',
            'the-spaceship':
              'Use scenario-console to advance one mission stage at the cost of one energy. Use scenario-energy to replenish one energy, up to three.',
            'the-roommates':
              'Use scenario-chores to complete a chore. Use scenario-turn to take an available turn, request or cancel a waiting place, or release your turn to the next person. After five events another person may take the turn.',
          }[publicWorld.scenarioState.scenarioId],
        }
      : {}),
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
  sceneSignal?: true;
  /**
   * Truncated raw provider output, present only on invalid-output fallbacks.
   * For local server logs only; never expose in snapshots or diagnostics
   * records, as it may echo private agent context.
   */
  invalidOutput?: string;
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

// Serializes rejected provider output for local server logs, bounded so a
// runaway response cannot flood them.
function describeProviderOutput(value: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? String(value);
  } catch {
    serialized = String(value);
  }
  return serialized.length > 2000
    ? `${serialized.slice(0, 2000)}… [truncated]`
    : serialized;
}

// Repairs common flattened provider output shapes without inventing values:
// a type string in the action field with the action's fields alongside it,
// or a bare action object missing the action wrapper. The rebuilt action is
// still validated by the strict action schema and the world rules.
function normalizeProviderOutput(output: unknown): unknown {
  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    return output;
  }
  const record = output as Record<string, unknown>;
  const lift = (type: unknown) => {
    const action: Record<string, unknown> = { type };
    for (const [key, value] of Object.entries(record)) {
      if (key !== 'action' && key !== 'sceneSignal' && key !== 'type') {
        action[key] = value;
      }
    }
    return {
      action,
      ...(record.sceneSignal === undefined
        ? {}
        : { sceneSignal: record.sceneSignal }),
    };
  };
  if (typeof record.action === 'string') return lift(record.action);
  if (!('action' in record) && typeof record.type === 'string') {
    return lift(record.type);
  }
  return output;
}

const worldRuleDetails = new Set([
  'Target position must be within the map',
  'Target position is occupied by another agent',
  'Target position is occupied by a scene character',
  'WHISPER requires another agent and text between 1 and 500 characters',
  'Object target does not exist in this world',
  'Scene characters cannot be used as objects',
  'SIT requires a seated object target',
  'Object must be within three tiles to interact',
  'Seat is occupied by another agent',
  'SLEEP requires a bed or sofa within three tiles',
]);

interface TilePosition {
  x: number;
  y: number;
}

function manhattan(left: TilePosition, right: TilePosition): number {
  return Math.abs(left.x - right.x) + Math.abs(left.y - right.y);
}

function isTileBlocked(
  world: WorldState,
  agentId: string,
  tile: TilePosition,
): boolean {
  return (
    world.agents.some(
      (agent) =>
        agent.id !== agentId &&
        agent.position.x === tile.x &&
        agent.position.y === tile.y,
    ) ||
    world.objects.some(
      (object) =>
        isSceneCharacterKind(object.kind) &&
        object.position.x === tile.x &&
        object.position.y === tile.y,
    )
  );
}

function nearestFreeTile(
  world: WorldState,
  agentId: string,
  closestTo: TilePosition,
  within?: { center: TilePosition; range: number },
): TilePosition | undefined {
  const actor = world.agents.find((agent) => agent.id === agentId);
  let best: TilePosition | undefined;
  for (let y = 0; y < world.map.height; y += 1) {
    for (let x = 0; x < world.map.width; x += 1) {
      if (actor && actor.position.x === x && actor.position.y === y) continue;
      if (within && manhattan({ x, y }, within.center) > within.range) continue;
      if (isTileBlocked(world, agentId, { x, y })) continue;
      if (!best || manhattan({ x, y }, closestTo) < manhattan(best, closestTo))
        best = { x, y };
    }
  }
  return best;
}

// Resolves a model-invented object id ("printer" for "office-printer") to
// the unique world object whose id or kind matches it, restricted to kinds
// the action can legally target. Ambiguous or unknown references stay
// unresolved and keep rejecting.
function resolveObjectTarget(
  world: WorldState,
  action: Extract<AgentAction, { type: 'USE_OBJECT' | 'SIT' }>,
): WorldState['objects'][number] | undefined {
  const requested = action.objectId.normalize('NFKC').toLowerCase().trim();
  if (requested.length < 3) return undefined;
  const matches = world.objects.filter((object) => {
    const usable =
      action.type === 'SIT'
        ? isSittableObjectKind(object.kind)
        : !isSceneCharacterKind(object.kind);
    if (!usable) return false;
    const id = object.id.toLowerCase();
    return (
      id.includes(requested) ||
      requested.includes(id) ||
      object.kind.toLowerCase() === requested
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

// Repairs near-miss intents into valid actions instead of rejecting them:
// out-of-map or blocked MOVE_TO targets snap to the nearest free tile, and
// out-of-reach object interactions become a walk toward the target.
function repairAgentAction(
  world: WorldState,
  agentId: string,
  action: AgentAction,
): { action: AgentAction; repaired?: string } {
  const actor = world.agents.find((agent) => agent.id === agentId);
  if (!actor) return { action };
  switch (action.type) {
    case 'MOVE_TO': {
      const clamped = {
        x: Math.min(action.position.x, world.map.width - 1),
        y: Math.min(action.position.y, world.map.height - 1),
      };
      const target = isTileBlocked(world, agentId, clamped)
        ? nearestFreeTile(world, agentId, clamped)
        : clamped;
      if (
        !target ||
        (target.x === action.position.x && target.y === action.position.y)
      )
        return { action };
      return {
        action: { type: 'MOVE_TO', position: target },
        repaired: 'moved to the nearest free tile',
      };
    }
    case 'USE_OBJECT':
    case 'SIT': {
      let objectId = action.objectId;
      let resolved: string | undefined;
      if (!world.objects.some((candidate) => candidate.id === objectId)) {
        const match = resolveObjectTarget(world, action);
        if (!match) return { action };
        objectId = match.id;
        // Only the resolved public object id goes into diagnostics details;
        // the raw model-provided id never does.
        resolved = `resolved object target to ${match.id}`;
      }
      const object = world.objects.find(
        (candidate) => candidate.id === objectId,
      );
      if (
        !object ||
        (action.type === 'USE_OBJECT' && isSceneCharacterKind(object.kind)) ||
        (action.type === 'SIT' && !isSittableObjectKind(object.kind))
      )
        return { action };
      if (manhattan(actor.position, object.position) <= INTERACTION_RANGE) {
        return resolved
          ? { action: { type: action.type, objectId }, repaired: resolved }
          : { action };
      }
      const approach = nearestFreeTile(world, agentId, actor.position, {
        center: object.position,
        range: INTERACTION_RANGE,
      });
      if (!approach)
        return resolved
          ? { action: { type: action.type, objectId }, repaired: resolved }
          : { action };
      return {
        action: { type: 'MOVE_TO', position: approach },
        repaired: `${resolved ? `${resolved}; ` : ''}${action.type} target out of reach, moving closer`,
      };
    }
    case 'INTERACT': {
      const target = world.agents.find(
        (candidate) => candidate.id === action.targetAgentId,
      );
      if (!target || target.id === agentId) return { action };
      const range = socialInteractionRange(action.interaction);
      if (manhattan(actor.position, target.position) <= range)
        return { action };
      const approach = nearestFreeTile(world, agentId, actor.position, {
        center: target.position,
        range,
      });
      if (!approach) return { action };
      return {
        action: { type: 'MOVE_TO', position: approach },
        repaired: 'interaction target out of reach, moving closer',
      };
    }
    case 'SLEEP': {
      const beds = world.objects.filter((object) =>
        isSleepableObjectKind(object.kind),
      );
      if (
        beds.length === 0 ||
        beds.some(
          (bed) => manhattan(actor.position, bed.position) <= INTERACTION_RANGE,
        )
      )
        return { action };
      const bed = beds.reduce((closest, candidate) =>
        manhattan(actor.position, candidate.position) <
        manhattan(actor.position, closest.position)
          ? candidate
          : closest,
      );
      const approach = nearestFreeTile(world, agentId, actor.position, {
        center: bed.position,
        range: INTERACTION_RANGE,
      });
      if (!approach) return { action };
      return {
        action: { type: 'MOVE_TO', position: approach },
        repaired: 'no bed in reach, moving toward one',
      };
    }
    default:
      return { action };
  }
}

const COMPLETED_POWER_CLAIM =
  /\b(?:(?:(?:i|we|he|she|they|you)(?:\s+have|\s+has|'ve|'s)?|[\p{L}][\p{L}'-]*\s+(?:has|have))\s+(?:successfully\s+|just\s+|already\s+)?(?:fixed|repaired|restored)\s+(?:the\s+)?(?:power|electricity|lights)|(?:the\s+)?(?:power|electricity|lights)\s+(?:(?:is|are)\s+(?:back(?:\s+on)?|restored|fixed|repaired|working(?:\s+again)?)|(?:has|have)\s+been\s+(?:restored|fixed|repaired)))\b/gu;
const COMPLETED_FIRE_CLAIM =
  /\b(?:(?:(?:i|we|he|she|they|you)(?:\s+have|\s+has|'ve|'s)?|[\p{L}][\p{L}'-]*\s+(?:has|have))\s+(?:successfully\s+|just\s+|already\s+)?(?:extinguished\s+(?:the\s+)?fire|put\s+out\s+(?:the\s+)?fire|put\s+(?:the\s+)?fire\s+out)|(?:the\s+)?fire\s+(?:(?:is)\s+(?:out|extinguished)|has\s+been\s+(?:extinguished|put\s+out)))\b/gu;

// Only completed, affirmative English claims are covered. This is a bounded
// contradiction check, not a semantic truth detector or a world-change parser.
function containsCompletedClaim(text: string, pattern: RegExp): boolean {
  for (const sentence of text.split(/[.!;\n]+/u)) {
    if (sentence.includes('?')) continue;
    for (const match of sentence.matchAll(pattern)) {
      const prefix = sentence.slice(0, match.index);
      if (
        /\b(?:if|unless|whether|when|once|suppose|imagine|wish|hope|maybe|perhaps|will|might|could|would|should|said|says|claimed|claims|heard|wonder|believe|think|thought)\b/u.test(
          prefix,
        ) ||
        /\b(?:not|never|no|cannot|can't|didn't|haven't|hasn't|isn't|aren't|don't|doesn't)\b/u.test(
          prefix,
        ) ||
        /["“”]/u.test(prefix) ||
        /^(?:will|would|could|should|might)\b/u.test(match[0])
      ) {
        continue;
      }
      return true;
    }
  }
  return false;
}

function contradictedCompletedEffect(
  world: WorldState,
  text: string,
): 'power-restored' | 'fire-extinguished' | undefined {
  const speech = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/[ \t]+/gu, ' ');
  if (
    world.environment?.lighting === 'outage' &&
    containsCompletedClaim(speech, COMPLETED_POWER_CLAIM)
  ) {
    return 'power-restored';
  }
  if (
    world.environment?.fire &&
    containsCompletedClaim(speech, COMPLETED_FIRE_CLAIM)
  ) {
    return 'fire-extinguished';
  }
  return undefined;
}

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
    const contradictedEffect = contradictedCompletedEffect(world, action.text);
    if (contradictedEffect) {
      return fallback(
        'invalid-action',
        `SPEAK: completed ${contradictedEffect} claim contradicts current environment`,
      );
    }
  }
  const repair = repairAgentAction(world, agentId, action);
  const checked = reduceWorld(world, { agentId, action: repair.action }, now);
  if (!checked.ok) {
    const rule = worldRuleDetails.has(checked.reason)
      ? checked.reason
      : 'World validation failed';
    return fallback('invalid-action', `${action.type}: ${rule}`);
  }
  return {
    action: repair.action,
    reason: 'accepted',
    ...(repair.repaired === undefined
      ? {}
      : { detail: `repaired: ${repair.repaired}` }),
  };
}

export async function decideAgentAction(
  worldInput: WorldState,
  agentId: string,
  dependencies: {
    provider: DecisionProvider;
    budget: DailyBudget;
    clock: Clock;
    timeoutMs: number;
    maxContextMemories?: number;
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
    rawOutput?: unknown,
  ): DecisionResult => ({
    action: { ...FALLBACK },
    reason,
    ...(detail === undefined ? {} : { detail }),
    ...(rawOutput === undefined
      ? {}
      : { invalidOutput: describeProviderOutput(rawOutput) }),
  });
  // Reserve space for the request envelope and instruction text as well as context.
  const contextSize = () =>
    new TextEncoder().encode(JSON.stringify(JSON.stringify(context))).length +
    4096;
  selectRelevantMemories(
    context,
    dependencies.budget.options.maxInputTokens,
    dependencies.maxContextMemories ?? DEFAULT_MAX_CONTEXT_MEMORIES,
  );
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
    const normalized = normalizeProviderOutput(result.output);
    const reshaped = normalized !== result.output;
    if (Array.isArray(normalized)) {
      return fallback(
        'invalid-output',
        'Expected exactly one action object; received an array of actions',
        result.output,
      );
    }
    if (
      typeof normalized !== 'object' ||
      normalized === null ||
      Array.isArray(normalized)
    ) {
      return fallback(
        'invalid-output',
        'Response must be a JSON object',
        result.output,
      );
    }
    const output = normalized as Record<string, unknown>;
    if (
      !('action' in output) ||
      Object.keys(output).some(
        (key) => key !== 'action' && key !== 'sceneSignal',
      ) ||
      (output.sceneSignal !== undefined && output.sceneSignal !== true)
    )
      return fallback(
        'invalid-output',
        'Response must contain an action and optional scene signal',
        result.output,
      );
    const action = AgentActionSchema.safeParse(output.action);
    if (!action.success) {
      const issue = action.error.issues[0];
      if (!issue)
        return fallback(
          'invalid-output',
          'Action schema validation failed',
          result.output,
        );
      const path = issue.path
        .filter(
          (part): part is string =>
            typeof part === 'string' && actionFields.has(part),
        )
        .join('.');
      return fallback(
        'invalid-output',
        `Action schema error: ${issue.code}${path ? ` at ${path}` : ''}`,
        result.output,
      );
    }
    const decision = validateAgentAction(world, agentId, action.data, now);
    const repaired =
      reshaped && decision.reason === 'accepted'
        ? {
            ...decision,
            detail: decision.detail
              ? `${decision.detail}; repaired: provider output shape`
              : 'repaired: provider output shape',
          }
        : decision;
    if (
      repaired.reason === 'accepted' &&
      action.data.type === 'SPEAK' &&
      output.sceneSignal === true
    )
      return { ...repaired, sceneSignal: true };
    return repaired;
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
    maxContextMemories?: number;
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
