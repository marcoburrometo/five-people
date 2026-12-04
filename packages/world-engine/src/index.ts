import {
  type AgentPrivateState,
  AgentPrivateStateSchema,
  type CharacterDynamics,
  CharacterDynamicsSchema,
  type Environment,
  EnvironmentSchema,
  isSceneCharacterKind,
  isSittableObjectKind,
  isSleepableObjectKind,
  type MapObject,
  MapObjectKindSchema,
  type ObjectEffect,
  objectAffordance,
  type ScenarioState,
  ScenarioStateSchema,
  type SceneChange,
  SceneChangeSchema,
  SocialInteractionSchema,
  type SpeechDelivery,
  SpeechDeliverySchema,
  socialInteractionRange,
  WorldEventSchema,
} from '@five-people/contracts';
import { advanceCharacterDynamics } from './character-dynamics.ts';
import { useScenarioObject } from './scenario-mechanics.ts';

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
  private: AgentPrivateState;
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
  scenarioState?: ScenarioState | undefined;
}

export type SimulationAction =
  | { type: 'MOVE_TO'; position: Position }
  | { type: 'SPEAK'; text: string; delivery?: SpeechDelivery | undefined }
  | { type: 'WHISPER'; targetAgentId: string; text: string }
  | {
      type: 'INTERACT';
      interaction:
        | 'wave'
        | 'nod'
        | 'point'
        | 'handshake'
        | 'high-five'
        | 'fist-bump'
        | 'shoulder-pat'
        | 'hug'
        | 'kiss'
        | 'push'
        | 'slap'
        | 'punch'
        | 'kick';
      targetAgentId: string;
    }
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
    recordMemories?: true | undefined;
    memoryVersion?: 1 | undefined;
    characterUpdates?:
      | { agentId: string; dynamics: CharacterDynamics }[]
      | undefined;
    environment?: Environment | undefined;
    scenarioState?: ScenarioState | undefined;
    objectEffect?: ObjectEffect | undefined;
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
    changes?: SceneChange[];
    memoryVersion?: 1;
    characterUpdates: { agentId: string; dynamics: CharacterDynamics }[];
  };
}

export function applySceneChanges(
  world: SimulationWorld,
  values: readonly SceneChange[],
  occurredAt: Date,
  eventId: string,
  recordMemories = true,
): { state: SimulationWorld; event: SceneChangedEvent } {
  if (values.length < 1 || values.length > 5)
    throw new RangeError('A scene plan requires one to five changes');
  const changes = values.map((value) => SceneChangeSchema.parse(value));
  let state = world;
  let result: ReturnType<typeof applySceneChange> | undefined;
  for (const change of changes) {
    result = applySceneChange(state, change, occurredAt, eventId, false);
    state = result.state;
  }
  if (!result) throw new Error('Empty scene plan');
  const first = changes[0];
  if (!first) throw new Error('Missing first scene change');
  const event: SceneChangedEvent = {
    ...result.event,
    sequence: world.sequence + 1,
    payload: {
      ...result.event.payload,
      change: first,
      ...(changes.length > 1 ? { changes } : {}),
      ...(recordMemories ? { memoryVersion: 1 } : {}),
    },
  };
  const finalState = { ...state, sequence: event.sequence };
  return {
    state: recordMemories
      ? recordSceneObservations(world, finalState, event)
      : finalState,
    event,
  };
}

export function applySceneChange(
  world: SimulationWorld,
  changeValue: unknown,
  occurredAt: Date,
  eventId: string,
  recordMemories = true,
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
      if (world.scenarioState && parsed.objectId.startsWith('scenario-'))
        throw new Error('Scenario objects cannot be removed');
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
    payload: {
      change: parsed,
      characterUpdates,
      ...(recordMemories ? { memoryVersion: 1 } : {}),
    },
  };
  const state: SimulationWorld = {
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
  };
  return {
    event,
    state: recordMemories
      ? recordSceneObservations(world, state, event)
      : state,
  };
}

function recordSceneObservations(
  before: SimulationWorld,
  state: SimulationWorld,
  event: SceneChangedEvent,
): SimulationWorld {
  return {
    ...state,
    agents: state.agents.map((agent) => {
      const positions = new Map(
        before.objects.map((object) => [object.id, object.position]),
      );
      const observed = (event.payload.changes ?? [event.payload.change]).filter(
        (change) => {
          let position: Position | undefined;
          if (change.type === 'add-object') {
            position = change.object.position;
            positions.set(change.object.id, position);
          } else if (change.type === 'remove-object') {
            position = positions.get(change.objectId);
            positions.delete(change.objectId);
          }
          return !position || manhattanDistance(agent.position, position) <= 5;
        },
      );
      if (!observed.length) return agent;
      return {
        ...agent,
        private: {
          ...agent.private,
          memories: [
            ...agent.private.memories,
            {
              recordedAt: event.occurredAt,
              content: JSON.stringify({ changes: observed }).slice(0, 1000),
              provenance: 'authoritative-event' as const,
              sourceSequence: event.sequence,
              sourceEventId: event.eventId,
              importance: 85,
              certainty: 1,
            },
          ].slice(-100),
        },
      };
    }),
  };
}

export interface RootInterventionEvent {
  version: 1;
  episodeId: string;
  eventId: string;
  sequence: number;
  occurredAt: string;
  type: 'root.intervention';
  payload: { text: string; memoryVersion?: 1 };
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
    !Object.keys(event.payload).every((key) =>
      ['text', 'memoryVersion'].includes(key),
    ) ||
    (event.payload.memoryVersion !== undefined &&
      event.payload.memoryVersion !== 1) ||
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
            ...(event.payload.memoryVersion === 1
              ? {
                  provenance: 'root-suggestion' as const,
                  sourceEventId: event.eventId,
                  sourceSequence: event.sequence,
                  importance: 90,
                  certainty: 0,
                }
              : {}),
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

export function createKeyedRandom(key: string): RandomSource {
  let seed = 2166136261;
  for (const character of key) {
    seed = Math.imul(seed ^ (character.codePointAt(0) ?? 0), 16777619);
  }
  return createSeededRandom(seed);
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
    !Object.keys(value).every((key) =>
      [
        'version',
        'episodeId',
        'sequence',
        'updatedAt',
        'map',
        'agents',
        'objects',
        'environment',
        'scenarioState',
      ].includes(key),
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
    (world.scenarioState !== undefined &&
      !ScenarioStateSchema.safeParse(world.scenarioState).success) ||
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
      !AgentPrivateStateSchema.safeParse(agent.private).success
    ) {
      return false;
    }
    agentIds.add(agent.id);
  }
  if (
    world.scenarioState?.scenarioId === 'the-roommates' &&
    ((world.scenarioState.turnAgentId !== null &&
      !agentIds.has(world.scenarioState.turnAgentId)) ||
      world.scenarioState.waitingAgentIds.some((id) => !agentIds.has(id)) ||
      (world.scenarioState.turnStartedSequence !== null &&
        world.scenarioState.turnStartedSequence > world.sequence))
  )
    return false;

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

function validateActionCommand(
  value: unknown,
  world: SimulationWorld,
  checkPower = true,
) {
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
        (!hasKeys(action, ['type', 'text']) &&
          !hasKeys(action, ['type', 'text', 'delivery'])) ||
        typeof action.text !== 'string' ||
        action.text.length < 1 ||
        action.text.length > 500 ||
        (action.delivery !== undefined &&
          !SpeechDeliverySchema.safeParse(action.delivery).success)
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
    case 'INTERACT': {
      if (
        !hasKeys(action, ['type', 'targetAgentId', 'interaction']) ||
        typeof action.targetAgentId !== 'string' ||
        action.targetAgentId === value.agentId
      ) {
        return 'INTERACT requires another agent as its target';
      }
      const interaction = SocialInteractionSchema.safeParse(action.interaction);
      if (!interaction.success)
        return 'INTERACT requires a supported interaction';
      const target = world.agents.find(
        (agent) => agent.id === action.targetAgentId,
      );
      if (!target) return 'INTERACT target does not exist';
      const actor = world.agents.find((agent) => agent.id === value.agentId);
      if (
        !actor ||
        manhattanDistance(actor.position, target.position) >
          socialInteractionRange(interaction.data)
      )
        return `INTERACT target must be within ${socialInteractionRange(interaction.data)} tiles`;
      break;
    }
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
      if (
        action.type === 'USE_OBJECT' &&
        checkPower &&
        world.environment?.lighting === 'outage' &&
        objectAffordance(object.kind).requiresPower
      )
        return 'Object requires power; restore it using a power-switch first';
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
    case 'INTERACT':
      return {
        type: action.type,
        targetAgentId: action.targetAgentId,
        interaction: action.interaction,
      };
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
  applyObjectEffects = true,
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

  const validationError = validateActionCommand(
    command,
    world,
    applyObjectEffects,
  );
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
  const usedObject =
    action.type === 'USE_OBJECT'
      ? world.objects.find((object) => object.id === action.objectId)
      : undefined;
  const scenarioResult =
    applyObjectEffects && world.scenarioState && usedObject
      ? useScenarioObject(
          world.scenarioState,
          usedObject.id,
          actor.id,
          world.sequence + 1,
        )
      : undefined;
  if (scenarioResult && 'reason' in scenarioResult)
    return { ok: false, state: world, reason: scenarioResult.reason };
  let effect =
    usedObject && applyObjectEffects
      ? objectAffordance(usedObject.kind).effect
      : undefined;
  let updatedEnvironment = world.environment;
  if (effect === 'restore-power' && world.environment?.lighting === 'outage') {
    updatedEnvironment = {
      ...(world.environment ?? {
        weather: 'clear',
        lighting: 'normal',
        fire: null,
        smoke: false,
      }),
      lighting: 'normal',
    };
  } else if (
    effect === 'extinguish-fire' &&
    world.environment?.fire &&
    manhattanDistance(actor.position, world.environment.fire) <=
      INTERACTION_RANGE
  ) {
    updatedEnvironment = { ...world.environment, fire: null, smoke: false };
  } else if (effect === 'restore-power' || effect === 'extinguish-fire') {
    effect = 'interact';
  }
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
  const characterUpdates =
    advanceDynamics || (effect && effect !== 'interact')
      ? world.agents.map((candidate) => ({
          agentId: candidate.id,
          dynamics: (() => {
            const dynamics = advanceCharacterDynamics(
              candidate.dynamics,
              occurredAt.toISOString(),
              candidate.id === actor.id && action.type !== 'WHISPER'
                ? action
                : undefined,
            );
            if (candidate.id !== actor.id || !effect) return dynamics;
            const bound = (value: number) => Math.min(100, Math.max(0, value));
            if (effect === 'refresh')
              dynamics.needs.rest = bound(dynamics.needs.rest - 10);
            if (effect === 'relax') {
              dynamics.needs.rest = bound(dynamics.needs.rest - 6);
              dynamics.mood.arousal = bound(dynamics.mood.arousal - 8);
            }
            if (effect === 'entertain') {
              dynamics.needs.connection = bound(dynamics.needs.connection - 5);
              dynamics.mood.valence = Math.min(100, dynamics.mood.valence + 8);
            }
            if (effect === 'exercise') {
              dynamics.needs.rest = bound(dynamics.needs.rest + 4);
              dynamics.mood.valence = Math.min(100, dynamics.mood.valence + 10);
            }
            if (effect === 'focus')
              dynamics.mood.arousal = bound(dynamics.mood.arousal - 5);
            return dynamics;
          })(),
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
      ...(effect ? { objectEffect: effect } : {}),
      ...(updatedEnvironment !== world.environment && updatedEnvironment
        ? { environment: updatedEnvironment }
        : {}),
      ...(scenarioResult && 'state' in scenarioResult
        ? { scenarioState: scenarioResult.state }
        : {}),
      ...(recordMemories ? { recordMemories: true as const } : {}),
      ...(recordMemories ? { memoryVersion: 1 } : {}),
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
    return recordMemories
      ? recordActionObservation(world, event, updated)
      : updated;
  });

  return {
    ok: true,
    state: {
      ...world,
      sequence,
      updatedAt: event.occurredAt,
      agents,
      ...(updatedEnvironment ? { environment: updatedEnvironment } : {}),
      ...(scenarioResult && 'state' in scenarioResult
        ? { scenarioState: scenarioResult.state }
        : {}),
    },
    event,
  };
}

function recordActionObservation(
  world: SimulationWorld,
  event: ActionAppliedEvent,
  updated: SimulationAgent,
): SimulationAgent {
  const actor = world.agents.find(
    (agent) => agent.id === event.payload.agentId,
  );
  const candidate = world.agents.find((agent) => agent.id === updated.id);
  if (!actor || !candidate)
    throw new Error('Memory observation roster is invalid');
  const { action, objectEffect: effect } = event.payload;
  const memoryVersion = event.payload.memoryVersion;
  const perceived =
    action.type === 'WHISPER'
      ? candidate.id === actor.id || candidate.id === action.targetAgentId
      : candidate.id === actor.id ||
        manhattanDistance(candidate.position, actor.position) <= 5;
  if (!perceived) return updated;
  const content = JSON.stringify({
    agentId: event.payload.agentId,
    action: event.payload.action,
    ...(memoryVersion && event.payload.objectEffect
      ? { objectEffect: event.payload.objectEffect }
      : {}),
    ...(memoryVersion && event.payload.environment
      ? {
          environment: {
            weather: event.payload.environment.weather,
            lighting: event.payload.environment.lighting,
            fire: event.payload.environment.fire,
            smoke: event.payload.environment.smoke,
          },
        }
      : {}),
  }).slice(0, 1000);
  return {
    ...updated,
    private: {
      ...updated.private,
      memories: [
        ...updated.private.memories,
        {
          recordedAt: event.occurredAt,
          content,
          ...(memoryVersion
            ? {
                provenance:
                  action.type === 'SPEAK'
                    ? ('reported-speech' as const)
                    : action.type === 'WHISPER'
                      ? ('private-whisper' as const)
                      : (effect && effect !== 'interact') ||
                          action.type === 'INTERACT'
                        ? ('authoritative-event' as const)
                        : ('direct-observation' as const),
                sourceSequence: event.sequence,
                sourceEventId: event.eventId,
                importance:
                  (effect && effect !== 'interact') ||
                  action.type === 'INTERACT'
                    ? 80
                    : action.type === 'SPEAK' || action.type === 'WHISPER'
                      ? 50
                      : 25,
                ...(action.type !== 'SPEAK' && action.type !== 'WHISPER'
                  ? { certainty: 1 }
                  : {}),
              }
            : {}),
        },
      ].slice(-100),
    },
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
        !Object.keys(event.payload).every((key) =>
          ['change', 'changes', 'characterUpdates', 'memoryVersion'].includes(
            key,
          ),
        ) ||
        !Object.hasOwn(event.payload, 'change') ||
        !Array.isArray(event.payload.characterUpdates)
      )
        throw new Error('Scene change payload is invalid');
      const changes =
        event.payload.changes === undefined
          ? [SceneChangeSchema.parse(event.payload.change)]
          : event.payload.changes;
      if (
        !Array.isArray(changes) ||
        JSON.stringify(changes[0]) !== JSON.stringify(event.payload.change)
      )
        throw new Error('Scene plan does not match its first change');
      const result = applySceneChanges(
        world,
        changes.map((change) => SceneChangeSchema.parse(change)),
        new Date(event.occurredAt),
        event.eventId,
        event.payload.memoryVersion === 1,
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
        !Object.keys(event.payload).every((key) =>
          ['text', 'memoryVersion'].includes(key),
        ) ||
        (event.payload.memoryVersion !== undefined &&
          event.payload.memoryVersion !== 1) ||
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
        payload: {
          text: event.payload.text,
          ...(event.payload.memoryVersion === 1 ? { memoryVersion: 1 } : {}),
        },
      });
      continue;
    }
    if (
      !isRecord(event.payload) ||
      !Object.keys(event.payload).every((key) =>
        [
          'agentId',
          'action',
          'recordMemories',
          'memoryVersion',
          'characterUpdates',
          'environment',
          'scenarioState',
          'objectEffect',
        ].includes(key),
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
    const recordedEvent = WorldEventSchema.parse(event);
    if (recordedEvent.type !== 'action.applied')
      throw new Error('Expected an action event');
    const before = world;
    const result = reduceWorld(
      world,
      { agentId: event.payload.agentId, action: event.payload.action },
      new Date(event.occurredAt),
      event.eventId,
      false,
      false,
      false,
    );
    if (!result.ok) {
      throw new Error(`Cannot replay event ${event.eventId}: ${result.reason}`);
    }
    let recordedState =
      event.payload.environment === undefined
        ? result.state
        : {
            ...result.state,
            environment: EnvironmentSchema.parse(event.payload.environment),
          };
    if (event.payload.scenarioState !== undefined)
      recordedState = {
        ...recordedState,
        scenarioState: ScenarioStateSchema.parse(event.payload.scenarioState),
      };
    const replayedAction = result.event.payload.action;
    if (
      event.payload.objectEffect === undefined &&
      replayedAction.type === 'USE_OBJECT' &&
      world.objects.some(
        (object) =>
          object.id === replayedAction.objectId &&
          object.kind === 'extinguisher',
      ) &&
      world.environment?.fire
    ) {
      const actor = world.agents.find(
        (agent) => agent.id === result.event.payload.agentId,
      );
      if (
        actor &&
        manhattanDistance(actor.position, world.environment.fire) <=
          INTERACTION_RANGE
      )
        recordedState = {
          ...recordedState,
          environment: { ...world.environment, fire: null, smoke: false },
        };
    }
    world = updates
      ? {
          ...recordedState,
          agents: recordedState.agents.map((agent) => {
            const update = updates?.find((item) => item.agentId === agent.id);
            if (!update)
              throw new Error(
                'Event character updates do not match the roster',
              );
            return { ...agent, dynamics: update.dynamics };
          }),
        }
      : recordedState;
    if (recordedEvent.payload.recordMemories)
      world = {
        ...world,
        agents: world.agents.map((agent) =>
          recordActionObservation(before, recordedEvent, agent),
        ),
      };
  }
  return world;
}
