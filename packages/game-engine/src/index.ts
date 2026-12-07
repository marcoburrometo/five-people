import {
  type CharacterCondition,
  type Position,
  type PublicReflection,
  type PublicSnapshot,
  PublicSnapshotSchema,
  type PublicWorldEvent,
  PublicWorldEventSchema,
} from '@five-people/contracts';

export const ROOM_TILE_SIZE = 32;
export const SCENE_HORIZONTAL_PADDING = 40;
export const SCENE_VERTICAL_PADDING = 96;

const roomStyles = {
  office: {
    floor: 0xc5b99d,
    light: 0xd0c4a8,
    shade: 0xb9ac91,
    line: 0xb5a98f,
    wall: 0x51483e,
    trim: 0x756958,
    pattern: 'tile',
  },
  cafe: {
    floor: 0xd1ae91,
    light: 0xecd2b2,
    shade: 0xaf816d,
    line: 0x9a6f5c,
    wall: 0x604535,
    trim: 0xb78862,
    pattern: 'checker',
  },
  studio: {
    floor: 0x8e899f,
    light: 0xb7aec3,
    shade: 0x706b82,
    line: 0x666278,
    wall: 0x373a55,
    trim: 0x777397,
    pattern: 'tile',
  },
  library: {
    floor: 0xa5815c,
    light: 0xc49b70,
    shade: 0x896849,
    line: 0x785a40,
    wall: 0x3e4c40,
    trim: 0x849075,
    pattern: 'plank',
  },
  workshop: {
    floor: 0x9b9b8d,
    light: 0xbab9a6,
    shade: 0x7d8074,
    line: 0x6a6d64,
    wall: 0x384849,
    trim: 0x899a8d,
    pattern: 'plank',
  },
} as const;

export function getRoomStyle(mapId: string) {
  const scenario =
    /^scenario-(the-open-office|the-family|the-party|the-cabin|the-spaceship|the-roommates)-[0-2]$/.exec(
      mapId,
    )?.[1];
  if (scenario) {
    switch (scenario) {
      case 'the-family':
        return { ...roomStyles.cafe, wall: 0x6a483d, trim: 0xc49970 };
      case 'the-party':
        return {
          ...roomStyles.studio,
          floor: 0x996c8d,
          light: 0xc69dbb,
          wall: 0x4d3159,
        };
      case 'the-cabin':
        return roomStyles.library;
      case 'the-spaceship':
        return {
          ...roomStyles.workshop,
          floor: 0x718b95,
          light: 0xa2bbc0,
          wall: 0x263e50,
          pattern: 'tile' as const,
        };
      case 'the-roommates':
        return {
          ...roomStyles.cafe,
          floor: 0xb9a77f,
          wall: 0x4d5b55,
          pattern: 'plank' as const,
        };
      default:
        return roomStyles.office;
    }
  }
  const match = /^room-(office|cafe|studio|library|workshop)-[0-2]$/.exec(
    mapId,
  );
  const name = match?.[1];
  switch (name) {
    case 'cafe':
    case 'studio':
    case 'library':
    case 'workshop':
      return roomStyles[name];
    default:
      return roomStyles.office;
  }
}

export function movementStepDuration(pathLength: number): number {
  return pathLength > 0 ? Math.min(200, 4000 / pathLength) : 0;
}

export function speechPanelDuration(textLength: number): number {
  return Math.min(10_000, Math.max(2_800, textLength * 45));
}

export type CharacterMood =
  | 'calm'
  | 'positive'
  | 'hopeful'
  | 'joyful'
  | 'excited'
  | 'tense'
  | 'anxious'
  | 'low'
  | 'sad'
  | 'distressed'
  | 'alert';

const reflections = {
  safety: 'I should find a safe way out.',
  help: 'I should check whether everyone needs help.',
  danger: 'Something may be dangerous; I need to pay attention.',
  work: 'I should stay focused on the work ahead.',
  listen: 'I should listen to what the others are saying.',
  uncertain: "I'm not sure what to do next.",
  positive: 'Maybe things are starting to look up.',
  calm: 'I need to stay calm and think clearly.',
} as const;

export function describeReflection(reflection: PublicReflection): string {
  return 'text' in reflection
    ? reflection.text
    : reflections[reflection.thought];
}

export function getCharacterMood(condition: CharacterCondition): CharacterMood {
  const { valence, arousal } = condition.mood;
  if (valence >= 60 && arousal >= 55) return 'joyful';
  if (valence >= 40 && arousal >= 55) return 'excited';
  if (valence >= 20) return 'positive';
  if (valence >= 10) return 'hopeful';
  if (valence <= -60 && arousal >= 55) return 'distressed';
  if (valence <= -60) return 'sad';
  if (valence <= -40 && arousal >= 55) return 'anxious';
  if (valence <= -20) return arousal >= 40 ? 'tense' : 'low';
  if (arousal >= 45) return 'alert';
  return 'calm';
}

const DIRECTIONS: readonly Position[] = [
  { x: 0, y: -1 },
  { x: -1, y: 0 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
];

function key(position: Position) {
  return `${position.x},${position.y}`;
}

function isWithinMap(position: Position, map: PublicSnapshot['map']) {
  return (
    Number.isInteger(position.x) &&
    Number.isInteger(position.y) &&
    position.x >= 0 &&
    position.y >= 0 &&
    position.x < map.width &&
    position.y < map.height
  );
}

export function findPresentationPath(
  map: PublicSnapshot['map'],
  start: Position,
  target: Position,
  blocked: readonly Position[],
): Position[] {
  if (!isWithinMap(start, map) || !isWithinMap(target, map)) {
    return [];
  }
  if (start.x === target.x && start.y === target.y) {
    return [];
  }

  const blockedCells = new Set(
    blocked
      .filter((position) => key(position) !== key(start))
      .map((position) => key(position)),
  );
  if (blockedCells.has(key(target))) {
    return [];
  }

  const queue = [start];
  const parents = new Map<string, Position | null>([[key(start), null]]);
  let destinationFound = false;

  for (
    let cursor = 0;
    cursor < queue.length && !destinationFound;
    cursor += 1
  ) {
    const current = queue[cursor];
    if (!current) continue;

    for (const direction of DIRECTIONS) {
      const next = { x: current.x + direction.x, y: current.y + direction.y };
      const nextKey = key(next);
      if (
        !isWithinMap(next, map) ||
        blockedCells.has(nextKey) ||
        parents.has(nextKey)
      ) {
        continue;
      }

      parents.set(nextKey, current);
      if (nextKey === key(target)) {
        destinationFound = true;
        break;
      }
      queue.push(next);
    }
  }

  if (!destinationFound) return [];

  const path: Position[] = [];
  let current: Position | null = target;
  while (current && key(current) !== key(start)) {
    path.push(current);
    current = parents.get(key(current)) ?? null;
  }
  return path.reverse();
}

export function getResponsiveCameraZoom(
  viewportWidth: number,
  viewportHeight: number,
  mapWidth: number,
  mapHeight: number,
  tileSize = ROOM_TILE_SIZE,
) {
  if (
    ![viewportWidth, viewportHeight, mapWidth, mapHeight, tileSize].every(
      (value) => Number.isFinite(value) && value > 0,
    )
  ) {
    throw new RangeError('Viewport and map dimensions must be positive');
  }
  const fit = Math.min(
    viewportWidth / (mapWidth * tileSize),
    viewportHeight / (mapHeight * tileSize),
  );
  return fit >= 1 ? Math.min(4, Math.floor(fit)) : fit;
}

export function getSceneCameraZoom(
  viewportWidth: number,
  viewportHeight: number,
  mapWidth: number,
  mapHeight: number,
) {
  // Keep the shared dimension validation, but let the scene fill fractional zooms.
  getResponsiveCameraZoom(viewportWidth, viewportHeight, mapWidth, mapHeight);
  return Math.min(
    4,
    viewportWidth / (mapWidth * ROOM_TILE_SIZE + SCENE_HORIZONTAL_PADDING),
    viewportHeight / (mapHeight * ROOM_TILE_SIZE + SCENE_VERTICAL_PADDING),
  );
}

export function validatePublicReplay(
  snapshotValue: unknown,
  eventValues: readonly unknown[],
): PublicWorldEvent[] {
  const snapshot = PublicSnapshotSchema.parse(snapshotValue);
  let expectedSequence = snapshot.sequence + 1;
  return eventValues.map((value) => {
    const event = PublicWorldEventSchema.parse(value);
    if (
      event.episodeId !== snapshot.episodeId ||
      event.sequence !== expectedSequence
    ) {
      throw new Error('Public replay must follow the snapshot event sequence');
    }
    expectedSequence += 1;
    return event;
  });
}

export type { Position, PublicSnapshot, PublicWorldEvent };
