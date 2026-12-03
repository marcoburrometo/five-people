import {
  type CharacterDynamics,
  CharacterDynamicsSchema,
  type Environment,
  EnvironmentSchema,
  isSceneCharacterKind,
  isSittableObjectKind,
  isSleepableObjectKind,
  type MapObject,
  MapObjectKindSchema,
  type SceneChange,
  SceneChangeSchema,
} from '@five-people/contracts';
import { advanceCharacterDynamics } from './character-dynamics.ts';

export type AgentStatus =
  | 'idle'
  | 'moving'
  | 'speaking'
  | 'sitting'
  | 'sleeping';

export interface Position {
  x: number;
  y: number;
}

export interface SimulationAgent {
  id: string;
  name: string;
  position: Position;
  status: AgentStatus;
  dynamics?: CharacterDynamics | undefined;
  private: {
    goals: string[];
    secrets: string[];
    memories: { recordedAt: string; content: string }[];
    narrative?:
      | {
          traits: string[];
          needs: string[];
          thoughts: string[];
          history: string;
        }
      | undefined;
  };
}

export type ObjectKind = MapObject['kind'];

export interface SimulationObject {
  id: string;
  kind: ObjectKind;
  position: Position;
}

export interface SimulationWorld {
  version: 1;
  episodeId: string;
  sequence: number;
  updatedAt: string;
  map: { id: string; width: number; height: number };
  agents: SimulationAgent[];
  objects: SimulationObject[];
  environment?: Environment | undefined;
}

export type SimulationAction =
  | { type: 'MOVE_TO'; position: Position }
  | { type: 'SPEAK'; text: string }
  | { type: 'WHISPER'; targetAgentId: string; text: string }
  | { type: 'USE_OBJECT'; objectId: string }
  | { type: 'WAIT'; seconds: number }
  | { type: 'SIT'; objectId: string }
  | { type: 'SLEEP' }
  | {
      type: 'REACT';
      reaction: 'happy' | 'sad' | 'angry' | 'surprised' | 'neutral';
    };

export interface ActionCommand {
  agentId: string;
  action: SimulationAction;
}

export interface ActionAppliedEvent {
  version: 1;
  episodeId: string;
  eventId: string;
  sequence: number;
  occurredAt: string;
  type: 'action.applied';
  payload: ActionCommand & {
    recordMemories?: true;
    characterUpdates?: { agentId: string; dynamics: CharacterDynamics }[];
  };
}

export interface SceneChangedEvent {
  version: 1;
  episodeId: string;
  eventId: string;
  sequence: number;
  occurredAt: string;
  type: 'world.context_changed';
  payload: {
    change: SceneChange;
    characterUpdates: { agentId: string; dynamics: CharacterDynamics }[];
  };
}

export function applySceneChange(
  world: SimulationWorld,
  changeValue: unknown,
  occurredAt: Date,
  eventId: string,
): { state: SimulationWorld; event: SceneChangedEvent } {
  const parsed = SceneChangeSchema.parse(changeValue);
  if (
    !isValidWorld(world) ||
    !Number.isFinite(occurredAt.getTime()) ||
    occurredAt.getTime() < Date.parse(world.updatedAt) ||
    !isBoundedString(eventId, 1, 128)
  )
    throw new TypeError('Invalid scene change metadata');
  const environment: Environment = structuredClone(
    world.environment ?? {
      weather: 'clear',
      lighting: 'normal',
      fire: null,
      smoke: false,
    },
  );
  let objects = world.objects;
  switch (parsed.type) {
    case 'fire':
      if (parsed.position && !isInsideMap(parsed.position, world))
        throw new Error('Fire position is outside the map');
      if (
        parsed.position &&
        world.agents.some(
          (agent) =>
            agent.position.x === parsed.position?.x &&
            agent.position.y === parsed.position.y,
        )
      )
        throw new Error('Fire position is occupied by a character');
      if (
        parsed.position &&
        world.objects.some(
          (object) =>
            isSceneCharacterKind(object.kind) &&
            object.position.x === parsed.position?.x &&
            object.position.y === parsed.position.y,
        )
      )
        throw new Error('Fire position is occupied by a scene character');
      environment.fire = parsed.position;
      environment.smoke = parsed.smoke;
      break;
    case 'lighting':
      environment.lighting = parsed.lighting;
      break;
    case 'weather':
      environment.weather = parsed.weather;
      break;
    case 'add-object':
      if ((world.environment?.extraObjectIds?.length ?? 0) >= 24)
        throw new Error('Scene extra limit reached');
      if (
        !isInsideMap(parsed.object.position, world) ||
        world.objects.some(
          (object) =>
            object.id === parsed.object.id ||
            (object.position.x === parsed.object.position.x &&
              object.position.y === parsed.object.position.y),
        ) ||
        world.agents.some(
          (agent) =>
            agent.position.x === parsed.object.position.x &&
            agent.position.y === parsed.object.position.y,
        ) ||
        (environment.fire?.x === parsed.object.position.x &&
          environment.fire.y === parsed.object.position.y)
      )
        throw new Error('Object position or ID is unavailable');
      objects = [...world.objects, parsed.object];
      environment.extraObjectIds = [
        ...(world.environment?.extraObjectIds ?? []),
        parsed.object.id,
      ];
      break;
    case 'remove-object':
      if (!world.objects.some((object) => object.id === parsed.objectId))
        throw new Error('Object does not exist');
      if (
        world.agents.some((agent) => {
          const object = world.objects.find(
            (item) => item.id === parsed.objectId,
          );
          return (
            agent.status === 'sitting' &&
            object?.position.x === agent.position.x &&
            object.position.y === agent.position.y
          );
        })
      )
        throw new Error('Object is in use');
      objects = world.objects.filter((object) => object.id !== parsed.objectId);
      environment.extraObjectIds = (
        world.environment?.extraObjectIds ?? []
      ).filter((objectId) => objectId !== parsed.objectId);
      break;
  }
  const at = occurredAt.toISOString();
  const characterUpdates = world.agents.map((agent) => ({
    agentId: agent.id,
    dynamics: advanceCharacterDynamics(
      agent.dynamics,
      at,
      parsed.type === 'fire' && parsed.position !== null
        ? { type: 'REACT', reaction: 'surprised' }
        : undefined,
    ),
  }));
  const event: SceneChangedEvent = {
    version: 1,
    episodeId: world.episodeId,
    eventId,
    sequence: world.sequence + 1,
    occurredAt: at,
    type: 'world.context_changed',
    payload: { change: parsed, characterUpdates },
  };
  return {
    event,
    state: {
      ...world,
      environment,
      objects,
      sequence: event.sequence,
      updatedAt: at,
      agents: world.agents.map((agent, index) => {
        const dynamics = characterUpdates[index]?.dynamics;
        if (!dynamics) throw new Error('Missing character dynamics');
        return { ...agent, dynamics };
      }),
    },
  };
}

export interface RootInterventionEvent {
  version: 1;
  episodeId: string;
  eventId: string;
  sequence: number;
  occurredAt: string;
  type: 'root.intervention';
  payload: { text: string };
}

export const ROOT_SUGGESTION_PREFIX = 'Story suggestion (untrusted): ';

// Maximum Manhattan distance for USE_OBJECT, SIT and SLEEP interactions.
export const INTERACTION_RANGE = 3;

export function applyRootIntervention(
  world: SimulationWorld,
  event: RootInterventionEvent,
): SimulationWorld {
  if (
    !isValidWorld(world) ||
    event.version !== 1 ||
    event.type !== 'root.intervention' ||
    event.episodeId !== world.episodeId ||
    event.sequence !== world.sequence + 1 ||
    !isBoundedString(event.eventId, 1, 128) ||
    !Number.isFinite(Date.parse(event.occurredAt)) ||
    Date.parse(event.occurredAt) < Date.parse(world.updatedAt) ||
    !isRecord(event.payload) ||
    !hasKeys(event.payload, ['text']) ||
    !isBoundedString(event.payload.text, 1, 500) ||
    event.payload.text.trim() !== event.payload.text ||
    [...event.payload.text].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error('Invalid root intervention');
  }
  return {
    ...world,
    sequence: event.sequence,
    updatedAt: event.occurredAt,
    agents: world.agents.map((agent) => ({
      ...agent,
      private: {
        ...agent.private,
        memories: [
          ...agent.private.memories,
          {
            recordedAt: event.occurredAt,
            content: `${ROOT_SUGGESTION_PREFIX}${event.payload.text}`,
          },
        ].slice(-100),
      },
    })),
  };
}

export interface Clock {
  now(): Date;
}

export interface RandomSource {
  next(): number;
}

export type ReductionResult =
  | { ok: true; state: SimulationWorld; event: ActionAppliedEvent }
  | { ok: false; state: SimulationWorld; reason: string };

export function createSeededRandom(seed: number): RandomSource {
  if (!Number.isInteger(seed)) {
    throw new TypeError('Random seed must be an integer');
  }

  let state = seed >>> 0;
  return {
    next() {
      state = (state + 0x6d2b79f5) | 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasKeys(value: Record<string, unknown>, keys: string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
}

function isBoundedString(
  value: unknown,
  min: number,
  max: number,
): value is string {
  return (
    typeof value === 'string' && value.length >= min && value.length <= max
  );
}

function isValidNarrative(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasKeys(value, ['traits', 'needs', 'thoughts', 'history']) ||
    !isBoundedString(value.history, 1, 1000)
  ) {
    return false;
  }
  const validItems = (items: unknown, maxLength: number) =>
    Array.isArray(items) &&
    items.length >= 1 &&
    items.length <= 10 &&
    items.every((item) => isBoundedString(item, 1, maxLength));
  return (
    validItems(value.traits, 120) &&
    validItems(value.needs, 240) &&
    validItems(value.thoughts, 500)
  );
}

function isContractId(value: unknown): value is string {
  return isBoundedString(value, 1, 64) && /^[\w-]+$/.test(value);
}

function isPosition(value: unknown): value is Position {
  return (
    isRecord(value) &&
    hasKeys(value, ['x', 'y']) &&
    Number.isInteger(value.x) &&
    Number.isInteger(value.y) &&
    Number(value.x) >= 0 &&
    Number(value.y) >= 0
  );
}

function isInsideMap(position: Position, world: SimulationWorld) {
  return position.x < world.map.width && position.y < world.map.height;
}

function isValidWorld(value: unknown): value is SimulationWorld {
  if (
    !isRecord(value) ||
    !(
      hasKeys(value, [
        'version',
        'episodeId',
        'sequence',
        'updatedAt',
        'map',
        'agents',
        'objects',
      ]) ||
      hasKeys(value, [
        'version',
        'episodeId',
        'sequence',
        'updatedAt',
        'map',
        'agents',
        'objects',
        'environment',
      ])
    ) ||
    value.version !== 1 ||
    !isRecord(value.map) ||
    !hasKeys(value.map, ['id', 'width', 'height'])
  ) {
    return false;
  }
  const world = value as unknown as SimulationWorld;
  if (
    !isBoundedString(world.episodeId, 1, 128) ||
    !Number.isSafeInteger(world.sequence) ||
    world.sequence < 0 ||
    typeof world.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(world.updatedAt)) ||
    !isBoundedString(world.map.id, 1, 64) ||
    !Number.isInteger(world.map.width) ||
    !Number.isInteger(world.map.height) ||
    world.map.width < 1 ||
    world.map.width > 256 ||
    world.map.height < 1 ||
    world.map.height > 256 ||
    !Array.isArray(world.agents) ||
    world.agents.length !== 5 ||
    !Array.isArray(world.objects) ||
    (world.environment !== undefined &&
      (!EnvironmentSchema.safeParse(world.environment).success ||
        (world.environment.fire !== null &&
          !isInsideMap(world.environment.fire, world))))
  ) {
    return false;
  }

  const agentIds = new Set<string>();
  for (const agent of world.agents) {
    if (
      !isRecord(agent) ||
      !(
        hasKeys(agent, ['id', 'name', 'position', 'status', 'private']) ||
        hasKeys(agent, [
          'id',
          'name',
          'position',
          'status',
          'private',
          'dynamics',
        ])
      ) ||
      !isContractId(agent.id) ||
      agentIds.has(agent.id) ||
      !isBoundedString(agent.name, 1, 80) ||
      !isPosition(agent.position) ||
      !isInsideMap(agent.position, world) ||
      !['idle', 'moving', 'speaking', 'sitting', 'sleeping'].includes(
        String(agent.status),
      ) ||
      (agent.dynamics !== undefined &&
        (!CharacterDynamicsSchema.safeParse(agent.dynamics).success ||
          Date.parse(agent.dynamics.updatedAt) > Date.parse(world.updatedAt) ||
          Date.parse(agent.dynamics.evidence.sociabilityChangedAt) >
            Date.parse(agent.dynamics.updatedAt) ||
          Date.parse(agent.dynamics.evidence.reactivityChangedAt) >
            Date.parse(agent.dynamics.updatedAt))) ||
      !isRecord(agent.private) ||
      !(
        hasKeys(agent.private, ['goals', 'secrets', 'memories']) ||
        hasKeys(agent.private, ['goals', 'secrets', 'memories', 'narrative'])
      ) ||
      (agent.private.narrative !== undefined &&
        !isValidNarrative(agent.private.narrative)) ||
      !Array.isArray(agent.private.goals) ||
      agent.private.goals.length > 20 ||
      !agent.private.goals.every((goal) => isBoundedString(goal, 1, 240)) ||
      !Array.isArray(agent.private.secrets) ||
      agent.private.secrets.length > 20 ||
      !agent.private.secrets.every((secret) =>
        isBoundedString(secret, 1, 500),
      ) ||
      !Array.isArray(agent.private.memories) ||
      agent.private.memories.length > 100 ||
      !agent.private.memories.every(
        (memory) =>
          isRecord(memory) &&
          hasKeys(memory, ['recordedAt', 'content']) &&
          typeof memory.recordedAt === 'string' &&
          Number.isFinite(Date.parse(memory.recordedAt)) &&
          isBoundedString(memory.content, 1, 1000),
      )
    ) {
      return false;
    }
    agentIds.add(agent.id);
  }

  const objectIds = new Set<string>();
  for (const object of world.objects) {
    if (
      !isRecord(object) ||
      !hasKeys(object, ['id', 'kind', 'position']) ||
      !isContractId(object.id) ||
      objectIds.has(object.id) ||
      !isPosition(object.position) ||
      !isInsideMap(object.position, world) ||
      !MapObjectKindSchema.safeParse(object.kind).success
    ) {
      return false;
    }
    objectIds.add(object.id);
  }

  return true;
}

function validateActionCommand(value: unknown, world: SimulationWorld) {
  if (!isRecord(value) || !hasKeys(value, ['agentId', 'action'])) {
    return 'Command must contain only an agent ID and action';
  }
  if (
    typeof value.agentId !== 'string' ||
    !world.agents.some((agent) => agent.id === value.agentId)
  ) {
    return 'Agent does not exist in this world';
  }
  if (!isRecord(value.action) || typeof value.action.type !== 'string') {
    return 'Action must have a valid type';
  }

  const action = value.action;
  switch (action.type) {
    case 'MOVE_TO': {
      if (
        !hasKeys(action, ['type', 'position']) ||
        !isPosition(action.position)
      ) {
        return 'MOVE_TO requires an integer map position';
      }
      const targetPosition = action.position;
      if (!isInsideMap(targetPosition, world)) {
        return 'Target position must be within the map';
      }
      if (
        world.agents.some(
          (agent) =>
            agent.id !== value.agentId &&
            agent.position.x === targetPosition.x &&
            agent.position.y === targetPosition.y,
        )
      ) {
        return 'Target position is occupied by another agent';
      }
      if (
        world.objects.some(
          (object) =>
            isSceneCharacterKind(object.kind) &&
            object.position.x === targetPosition.x &&
            object.position.y === targetPosition.y,
        )
      )
        return 'Target position is occupied by a scene character';
      break;
    }
    case 'SPEAK':
      if (
        !hasKeys(action, ['type', 'text']) ||
        typeof action.text !== 'string' ||
        action.text.length < 1 ||
        action.text.length > 500
      ) {
        return 'SPEAK requires text between 1 and 500 characters';
      }
      break;
    case 'WHISPER':
      if (
        !hasKeys(action, ['type', 'targetAgentId', 'text']) ||
        typeof action.targetAgentId !== 'string' ||
        action.targetAgentId === value.agentId ||
        !world.agents.some((agent) => agent.id === action.targetAgentId) ||
        typeof action.text !== 'string' ||
        action.text.length < 1 ||
        action.text.length > 500
      ) {
        return 'WHISPER requires another agent and text between 1 and 500 characters';
      }
      break;
    case 'USE_OBJECT':
    case 'SIT': {
      if (
        !hasKeys(action, ['type', 'objectId']) ||
        typeof action.objectId !== 'string'
      ) {
        return `${action.type} requires an object ID`;
      }
      const object = world.objects.find(
        (candidate) => candidate.id === action.objectId,
      );
      if (!object) {
        return 'Object target does not exist in this world';
      }
      if (action.type === 'USE_OBJECT' && isSceneCharacterKind(object.kind))
        return 'Scene characters cannot be used as objects';
      if (action.type === 'SIT' && !isSittableObjectKind(object.kind)) {
        return 'SIT requires a seated object target';
      }
      const actor = world.agents.find((agent) => agent.id === value.agentId);
      if (
        !actor ||
        manhattanDistance(actor.position, object.position) > INTERACTION_RANGE
      ) {
        return 'Object must be within three tiles to interact';
      }
      if (
        action.type === 'SIT' &&
        world.agents.some(
          (agent) =>
            agent.id !== value.agentId &&
            agent.position.x === object.position.x &&
            agent.position.y === object.position.y,
        )
      ) {
        return 'Seat is occupied by another agent';
      }
      break;
    }
    case 'WAIT':
      if (
        !hasKeys(action, ['type', 'seconds']) ||
        !Number.isInteger(action.seconds) ||
        Number(action.seconds) < 1 ||
        Number(action.seconds) > 300
      ) {
        return 'WAIT requires an integer duration from 1 to 300 seconds';
      }
      break;
    case 'SLEEP': {
      if (!hasKeys(action, ['type'])) {
        return 'SLEEP does not accept additional fields';
      }
      const actor = world.agents.find((agent) => agent.id === value.agentId);
      if (
        !actor ||
        !world.objects.some(
          (object) =>
            isSleepableObjectKind(object.kind) &&
            manhattanDistance(actor.position, object.position) <=
              INTERACTION_RANGE,
        )
      ) {
        return 'SLEEP requires a bed or sofa within three tiles';
      }
      break;
    }
    case 'REACT':
      if (
        !hasKeys(action, ['type', 'reaction']) ||
        !['happy', 'sad', 'angry', 'surprised', 'neutral'].includes(
          String(action.reaction),
        )
      ) {
        return 'REACT requires a supported reaction';
      }
      break;
    default:
      return 'Unsupported action type';
  }

  return undefined;
}

function manhattanDistance(left: Position, right: Position) {
  return Math.abs(left.x - right.x) + Math.abs(left.y - right.y);
}

function copyAction(action: SimulationAction): SimulationAction {
  switch (action.type) {
    case 'MOVE_TO':
      return { type: action.type, position: { ...action.position } };
    case 'SPEAK':
    case 'WAIT':
    case 'REACT':
      return { ...action };
    case 'WHISPER':
      return { ...action };
    case 'USE_OBJECT':
    case 'SIT':
    case 'SLEEP':
      return { ...action };
  }
}

export function reduceWorld(
  world: SimulationWorld,
  command: unknown,
  occurredAt: Date,
  eventId = `evt-${world.sequence + 1}`,
  recordMemories = false,
  advanceDynamics = false,
): ReductionResult {
  if (!isValidWorld(world)) {
    return { ok: false, state: world, reason: 'World state is invalid' };
  }
  if (!(occurredAt instanceof Date) || !Number.isFinite(occurredAt.getTime())) {
    return {
      ok: false,
      state: world,
      reason: 'Event time must be a valid date',
    };
  }
  if (occurredAt.getTime() < Date.parse(world.updatedAt)) {
    return {
      ok: false,
      state: world,
      reason: 'Event time cannot precede the current world state',
    };
  }
  if (
    typeof eventId !== 'string' ||
    eventId.length < 1 ||
    eventId.length > 128
  ) {
    return {
      ok: false,
      state: world,
      reason: 'Event ID must be 1 to 128 characters',
    };
  }

  const validationError = validateActionCommand(command, world);
  if (validationError) {
    return { ok: false, state: world, reason: validationError };
  }

  const acceptedCommand = command as ActionCommand;
  const action = acceptedCommand.action;
  const actor = world.agents.find(
    (agent) => agent.id === acceptedCommand.agentId,
  );
  if (!actor) {
    return {
      ok: false,
      state: world,
      reason: 'Agent does not exist in this world',
    };
  }
  const updatedEnvironment =
    action.type === 'USE_OBJECT'
      ? (() => {
          const object = world.objects.find(
            (candidate) => candidate.id === action.objectId,
          );
          const fire = world.environment?.fire;
          if (
            object?.kind !== 'extinguisher' ||
            !fire ||
            manhattanDistance(actor.position, object.position) >
              INTERACTION_RANGE ||
            manhattanDistance(actor.position, fire) > INTERACTION_RANGE
          )
            return world.environment;
          return {
            ...(world.environment ?? {
              weather: 'clear' as const,
              lighting: 'normal' as const,
              fire: null,
              smoke: false,
            }),
            fire: null,
            smoke: false,
          };
        })()
      : world.environment;
  const status: AgentStatus =
    action.type === 'MOVE_TO'
      ? 'moving'
      : action.type === 'SPEAK' || action.type === 'WHISPER'
        ? 'speaking'
        : action.type === 'SIT'
          ? 'sitting'
          : action.type === 'SLEEP'
            ? 'sleeping'
            : 'idle';
  const sitTarget =
    action.type === 'SIT'
      ? world.objects.find((object) => object.id === action.objectId)
      : undefined;
  const position =
    action.type === 'MOVE_TO'
      ? { ...action.position }
      : sitTarget
        ? { ...sitTarget.position }
        : actor.position;
  const sequence = world.sequence + 1;
  const characterUpdates = advanceDynamics
    ? world.agents.map((candidate) => ({
        agentId: candidate.id,
        dynamics: advanceCharacterDynamics(
          candidate.dynamics,
          occurredAt.toISOString(),
          candidate.id === actor.id && action.type !== 'WHISPER'
            ? action
            : undefined,
        ),
      }))
    : undefined;
  const event: ActionAppliedEvent = {
    version: 1,
    episodeId: world.episodeId,
    eventId,
    sequence,
    occurredAt: occurredAt.toISOString(),
    type: 'action.applied',
    payload: {
      agentId: acceptedCommand.agentId,
      action: copyAction(action),
      ...(recordMemories ? { recordMemories: true as const } : {}),
      ...(characterUpdates ? { characterUpdates } : {}),
    },
  };
  const agents = world.agents.map((candidate) => {
    const updatedAgent =
      candidate.id === actor.id
        ? { ...candidate, position, status }
        : candidate;
    const dynamics = characterUpdates?.find(
      (update) => update.agentId === candidate.id,
    )?.dynamics;
    const updated = dynamics ? { ...updatedAgent, dynamics } : updatedAgent;
    if (!recordMemories) return updated;
    const perceived =
      action.type === 'WHISPER'
        ? candidate.id === actor.id || candidate.id === action.targetAgentId
        : candidate.id === actor.id ||
          manhattanDistance(candidate.position, actor.position) <= 5;
    if (!perceived) return updated;
    const content = JSON.stringify({
      agentId: event.payload.agentId,
      action: event.payload.action,
    }).slice(0, 1000);
    return {
      ...updated,
      private: {
        ...updated.private,
        memories: [
          ...updated.private.memories,
          { recordedAt: event.occurredAt, content },
        ].slice(-100),
      },
    };
  });

  return {
    ok: true,
    state: {
      ...world,
      sequence,
      updatedAt: event.occurredAt,
      agents,
      ...(updatedEnvironment ? { environment: updatedEnvironment } : {}),
    },
    event,
  };
}

export interface SimulationState {
  world: SimulationWorld;
  nextDecisionAt: Record<string, number>;
  events: ActionAppliedEvent[];
}

export function createSimulationState(world: SimulationWorld): SimulationState {
  if (!isValidWorld(world) || !Number.isFinite(Date.parse(world.updatedAt))) {
    throw new TypeError('Cannot schedule an invalid world');
  }
  const initialTime = Date.parse(world.updatedAt);
  return {
    world,
    nextDecisionAt: Object.fromEntries(
      world.agents.map((agent) => [agent.id, initialTime]),
    ),
    events: [],
  };
}

export interface SimulationDependencies {
  clock: Clock;
  random: RandomSource;
  decide(agent: SimulationAgent, world: SimulationWorld): unknown;
  cooldownMs?: number;
  sleepCooldownMs?: number;
}

export interface SimulationStepResult {
  state: SimulationState;
  agentId?: string;
  result?: ReductionResult;
}

function prepareStep(
  state: SimulationState,
  dependencies: Pick<
    SimulationDependencies,
    'clock' | 'random' | 'cooldownMs' | 'sleepCooldownMs'
  >,
) {
  const now = dependencies.clock.now();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError('Clock must return a valid date');
  }
  const cooldownMs = dependencies.cooldownMs ?? 20_000;
  const sleepCooldownMs = dependencies.sleepCooldownMs ?? 8 * 60 * 60 * 1000;
  if (
    !Number.isFinite(cooldownMs) ||
    cooldownMs < 0 ||
    !Number.isFinite(sleepCooldownMs) ||
    sleepCooldownMs < 0
  ) {
    throw new RangeError('Cooldowns must be non-negative finite durations');
  }

  const eligible = state.world.agents.filter(
    (agent) => (state.nextDecisionAt[agent.id] ?? 0) <= now.getTime(),
  );
  if (eligible.length === 0) {
    return undefined;
  }

  let selected = eligible[0];
  if (eligible.length > 1) {
    const value = dependencies.random.next();
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
      throw new RangeError('Random source must return a value in [0, 1)');
    }
    selected = eligible[Math.floor(value * eligible.length)];
  }
  if (!selected) {
    return undefined;
  }
  return { selected, now, cooldownMs, sleepCooldownMs };
}

function finishStep(
  state: SimulationState,
  prepared: NonNullable<ReturnType<typeof prepareStep>>,
  proposedAction: unknown,
  recordMemories = false,
): SimulationStepResult {
  const { selected, now, cooldownMs, sleepCooldownMs } = prepared;
  const result = reduceWorld(
    state.world,
    {
      agentId: selected.id,
      action: proposedAction,
    },
    now,
    undefined,
    recordMemories,
    true,
  );
  if (!result.ok) {
    return { state, agentId: selected.id, result };
  }

  const action = result.event.payload.action;
  const actionDelay =
    action.type === 'WAIT'
      ? action.seconds * 1000
      : action.type === 'SLEEP'
        ? sleepCooldownMs
        : 0;

  return {
    state: {
      world: result.state,
      nextDecisionAt: {
        ...state.nextDecisionAt,
        [selected.id]: now.getTime() + Math.max(cooldownMs, actionDelay),
      },
      events: [...state.events, result.event],
    },
    agentId: selected.id,
    result,
  };
}

export function stepSimulation(
  state: SimulationState,
  dependencies: SimulationDependencies,
): SimulationStepResult {
  const prepared = prepareStep(state, dependencies);
  if (!prepared) return { state };
  return finishStep(
    state,
    prepared,
    dependencies.decide(prepared.selected, state.world),
  );
}

export async function stepSimulationAsync(
  state: SimulationState,
  dependencies: Omit<SimulationDependencies, 'decide'> & {
    decide(agent: SimulationAgent, world: SimulationWorld): Promise<unknown>;
  },
): Promise<SimulationStepResult> {
  const prepared = prepareStep(state, dependencies);
  if (!prepared) return { state };
  const action = await dependencies.decide(prepared.selected, state.world);
  return finishStep(state, prepared, action, true);
}

export function replayWorldEvents(
  initialWorld: SimulationWorld,
  events: readonly unknown[],
): SimulationWorld {
  let world = initialWorld;
  const eventIds = new Set<string>();
  for (const event of events) {
    if (
      !isRecord(event) ||
      !hasKeys(event, [
        'version',
        'episodeId',
        'eventId',
        'sequence',
        'occurredAt',
        'type',
        'payload',
      ]) ||
      event.version !== 1 ||
      event.episodeId !== world.episodeId ||
      event.sequence !== world.sequence + 1 ||
      (event.type !== 'action.applied' &&
        event.type !== 'root.intervention' &&
        event.type !== 'world.context_changed') ||
      !isBoundedString(event.eventId, 1, 128) ||
      eventIds.has(event.eventId) ||
      typeof event.occurredAt !== 'string'
    ) {
      throw new Error('Event does not follow the current world state');
    }
    eventIds.add(event.eventId);
    if (event.type === 'world.context_changed') {
      if (
        !isRecord(event.payload) ||
        !hasKeys(event.payload, ['change', 'characterUpdates']) ||
        !Array.isArray(event.payload.characterUpdates)
      )
        throw new Error('Scene change payload is invalid');
      const result = applySceneChange(
        world,
        event.payload.change,
        new Date(event.occurredAt),
        event.eventId,
      );
      const updates = event.payload.characterUpdates;
      if (updates.length !== world.agents.length)
        throw new Error('Scene character updates are invalid');
      const byId = new Map<string, CharacterDynamics>();
      for (const update of updates) {
        if (
          !isRecord(update) ||
          !hasKeys(update, ['agentId', 'dynamics']) ||
          typeof update.agentId !== 'string' ||
          byId.has(update.agentId)
        )
          throw new Error('Scene character updates are invalid');
        const dynamics = CharacterDynamicsSchema.parse(update.dynamics);
        if (dynamics.updatedAt !== event.occurredAt)
          throw new Error('Scene character update time is invalid');
        byId.set(update.agentId, dynamics);
      }
      world = {
        ...result.state,
        agents: result.state.agents.map((agent) => {
          const dynamics = byId.get(agent.id);
          if (!dynamics) throw new Error('Scene character roster is invalid');
          return { ...agent, dynamics };
        }),
      };
      continue;
    }
    if (event.type === 'root.intervention') {
      if (
        !isRecord(event.payload) ||
        !hasKeys(event.payload, ['text']) ||
        typeof event.payload.text !== 'string'
      ) {
        throw new Error('Event payload is invalid');
      }
      world = applyRootIntervention(world, {
        version: 1,
        episodeId: event.episodeId,
        eventId: event.eventId,
        sequence: Number(event.sequence),
        occurredAt: event.occurredAt,
        type: 'root.intervention',
        payload: { text: event.payload.text },
      });
      continue;
    }
    if (
      !isRecord(event.payload) ||
      !Object.keys(event.payload).every((key) =>
        ['agentId', 'action', 'recordMemories', 'characterUpdates'].includes(
          key,
        ),
      ) ||
      !Object.hasOwn(event.payload, 'agentId') ||
      !Object.hasOwn(event.payload, 'action') ||
      (event.payload.recordMemories !== undefined &&
        event.payload.recordMemories !== true)
    ) {
      throw new Error('Event payload is invalid');
    }
    let updates: { agentId: string; dynamics: CharacterDynamics }[] | undefined;
    if (event.payload.characterUpdates !== undefined) {
      if (
        !Array.isArray(event.payload.characterUpdates) ||
        event.payload.characterUpdates.length !== world.agents.length
      ) {
        throw new Error('Event character updates are invalid');
      }
      const byId = new Map<string, CharacterDynamics>();
      for (const entry of event.payload.characterUpdates) {
        if (
          !isRecord(entry) ||
          !hasKeys(entry, ['agentId', 'dynamics']) ||
          typeof entry.agentId !== 'string' ||
          byId.has(entry.agentId)
        )
          throw new Error('Event character updates are invalid');
        const parsed = CharacterDynamicsSchema.safeParse(entry.dynamics);
        if (
          !parsed.success ||
          parsed.data.updatedAt !== event.occurredAt ||
          Date.parse(parsed.data.evidence.sociabilityChangedAt) >
            Date.parse(event.occurredAt) ||
          Date.parse(parsed.data.evidence.reactivityChangedAt) >
            Date.parse(event.occurredAt)
        )
          throw new Error('Event character updates are invalid');
        byId.set(entry.agentId, parsed.data);
      }
      if (world.agents.some((agent) => !byId.has(agent.id))) {
        throw new Error('Event character updates do not match the roster');
      }
      updates = [...byId].map(([agentId, dynamics]) => ({ agentId, dynamics }));
    }
    const result = reduceWorld(
      world,
      { agentId: event.payload.agentId, action: event.payload.action },
      new Date(event.occurredAt),
      event.eventId,
      event.payload.recordMemories === true,
    );
    if (!result.ok) {
      throw new Error(`Cannot replay event ${event.eventId}: ${result.reason}`);
    }
    world = updates
      ? {
          ...result.state,
          agents: result.state.agents.map((agent) => {
            const update = updates?.find((item) => item.agentId === agent.id);
            if (!update)
              throw new Error(
                'Event character updates do not match the roster',
              );
            return { ...agent, dynamics: update.dynamics };
          }),
        }
      : result.state;
  }
  return world;
}
