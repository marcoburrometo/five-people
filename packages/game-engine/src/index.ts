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

export function movementStepDuration(pathLength: number): number {
  return pathLength > 0 ? Math.min(200, 4000 / pathLength) : 0;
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
