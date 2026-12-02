import {
  type CharacterCondition,
  type Position,
  type PublicSnapshot,
  PublicSnapshotSchema,
  type PublicWorldEvent,
  PublicWorldEventSchema,
} from '@five-people/contracts';

export const ROOM_TILE_SIZE = 32;
export const SCENE_HORIZONTAL_PADDING = 40;
export const SCENE_VERTICAL_PADDING = 96;

export type CharacterMood = 'calm' | 'positive' | 'tense' | 'low' | 'alert';

export function getCharacterMood(condition: CharacterCondition): CharacterMood {
  const { valence, arousal } = condition.mood;
  return valence >= 20
    ? 'positive'
    : valence <= -20
      ? arousal >= 40
        ? 'tense'
        : 'low'
      : arousal >= 45
        ? 'alert'
        : 'calm';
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
  return Math.min(
    getResponsiveCameraZoom(viewportWidth, viewportHeight, mapWidth, mapHeight),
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
