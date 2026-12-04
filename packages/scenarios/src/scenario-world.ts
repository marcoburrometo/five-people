import type {
  MapObject,
  OfficeSetup,
  ScenarioId,
  ScenarioState,
} from '@five-people/contracts';
import { ScenarioIdSchema, WorldStateSchema } from '@five-people/contracts';
import type { RandomSource } from '@five-people/world-engine';
import { authoredScenarioSetup, scenarioTemplates } from './catalogue.ts';
import { createOfficeWorld } from './index.ts';
import { restartRoomLayout } from './room-layout.ts';

const mechanics: Partial<
  Record<ScenarioId, { state: ScenarioState; objects: MapObject[] }>
> = {
  'the-family': {
    state: { scenarioId: 'the-family', choresRemaining: 3 },
    objects: [
      { id: 'scenario-chores', kind: 'whiteboard', position: { x: 2, y: 4 } },
    ],
  },
  'the-party': {
    state: { scenarioId: 'the-party', refreshments: 3, musicPlaying: false },
    objects: [
      { id: 'scenario-music', kind: 'radio', position: { x: 2, y: 4 } },
      { id: 'scenario-refreshments', kind: 'table', position: { x: 8, y: 4 } },
      {
        id: 'scenario-supplies',
        kind: 'refrigerator',
        position: { x: 14, y: 4 },
      },
    ],
  },
  'the-cabin': {
    state: { scenarioId: 'the-cabin', fuel: 2, fuelSupply: 2, heating: false },
    objects: [
      { id: 'scenario-heater', kind: 'fireplace', position: { x: 2, y: 4 } },
      { id: 'scenario-fuel', kind: 'box', position: { x: 8, y: 4 } },
    ],
  },
  'the-spaceship': {
    state: { scenarioId: 'the-spaceship', energy: 2, missionStage: 0 },
    objects: [
      { id: 'scenario-console', kind: 'computer', position: { x: 2, y: 4 } },
      { id: 'scenario-energy', kind: 'box', position: { x: 8, y: 4 } },
    ],
  },
  'the-roommates': {
    state: {
      scenarioId: 'the-roommates',
      choresRemaining: 3,
      turnAgentId: null,
      turnStartedSequence: null,
      waitingAgentIds: [],
    },
    objects: [
      { id: 'scenario-chores', kind: 'whiteboard', position: { x: 2, y: 4 } },
      { id: 'scenario-turn', kind: 'chair', position: { x: 8, y: 4 } },
    ],
  },
};

export function createScenarioWorld(
  scenarioId: ScenarioId,
  episodeId: string,
  startsAt: string,
  options?: {
    setup?: OfficeSetup;
    initialSuggestion?: string;
    random?: RandomSource;
    previousMapId?: string;
  },
) {
  const id = ScenarioIdSchema.parse(scenarioId);
  const scenario = scenarioTemplates.find((entry) => entry.id === id);
  if (!scenario) throw new Error(`Unknown scenario: ${id}`);
  const prefix = `scenario-${id}-`;
  const previousVariant = options?.previousMapId?.startsWith(prefix)
    ? options.previousMapId.slice(prefix.length)
    : undefined;
  const layout = restartRoomLayout(
    episodeId,
    scenario.theme,
    previousVariant === undefined
      ? undefined
      : `room-${scenario.theme}-${previousVariant}`,
  );
  const variant = layout.map.id.slice(`room-${scenario.theme}-`.length);
  const world = createOfficeWorld(episodeId, startsAt, {
    setup: options?.setup ?? authoredScenarioSetup(id),
    ...(options?.initialSuggestion
      ? { initialSuggestion: options.initialSuggestion }
      : {}),
    ...(options?.random ? { random: options.random } : {}),
    restartLayout: {
      ...layout,
      map: { ...layout.map, id: `${prefix}${variant}` },
      scenarioId: id,
      title: scenario.title,
    },
  });
  const mechanic = mechanics[id];
  return WorldStateSchema.parse({
    ...world,
    ...(mechanic
      ? {
          scenarioState: mechanic.state,
          objects: [...world.objects, ...mechanic.objects],
        }
      : {}),
    ...(id === 'the-cabin'
      ? {
          environment: {
            weather: 'storm',
            lighting: 'normal',
            fire: null,
            smoke: false,
          },
        }
      : {}),
  });
}
