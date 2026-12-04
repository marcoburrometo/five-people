import type { MapObject, RoomTheme } from '@five-people/contracts';
import { createKeyedRandom } from '@five-people/world-engine';

const themes: Record<
  RoomTheme,
  { title: string; objects: MapObject['kind'][] }
> = {
  office: {
    title: 'The Office',
    objects: [
      'desk',
      'desk',
      'desk',
      'desk',
      'desk',
      'table',
      'phone',
      'printer',
      'coffee-machine',
      'sofa',
      'plant',
      'radio',
    ],
  },
  cafe: {
    title: 'The Cafe',
    objects: [
      'table',
      'table',
      'chair',
      'chair',
      'stool',
      'desk',
      'coffee-machine',
      'oven',
      'refrigerator',
      'plant',
      'sofa',
      'radio',
    ],
  },
  studio: {
    title: 'The Studio',
    objects: [
      'desk',
      'computer',
      'piano',
      'guitar',
      'speaker',
      'table',
      'chair',
      'sofa',
      'lamp',
      'plant',
      'bookshelf',
      'tv',
    ],
  },
  library: {
    title: 'The Library',
    objects: [
      'bookshelf',
      'bookshelf',
      'table',
      'chair',
      'chair',
      'desk',
      'book',
      'lamp',
      'sofa',
      'plant',
      'clock',
      'cabinet',
    ],
  },
  workshop: {
    title: 'The Workshop',
    objects: [
      'desk',
      'desk',
      'table',
      'stool',
      'computer',
      'whiteboard',
      'shelf',
      'box',
      'lamp',
      'cabinet',
      'plant',
      'radio',
    ],
  },
};

const slots = [
  { x: 2, y: 3 },
  { x: 5, y: 3 },
  { x: 8, y: 3 },
  { x: 11, y: 3 },
  { x: 14, y: 3 },
  { x: 2, y: 6 },
  { x: 5, y: 6 },
  { x: 8, y: 6 },
  { x: 11, y: 6 },
  { x: 14, y: 6 },
  { x: 1, y: 8 },
  { x: 16, y: 8 },
] as const;

export function restartRoomLayout(
  episodeId: string,
  theme: RoomTheme,
  previousMapId?: string,
) {
  const info = themes[theme];
  const prefix = `room-${theme}-`;
  const previous = previousMapId?.startsWith(prefix)
    ? Number(previousMapId.slice(prefix.length))
    : -1;
  const random = createKeyedRandom(
    JSON.stringify(['restart-room-v1', episodeId, theme]),
  );
  const choices = [0, 1, 2].filter((variant) => variant !== previous);
  const variant = choices[Math.floor(random.next() * choices.length)];
  if (variant === undefined) throw new Error('Room layout selection failed');
  const objects: MapObject[] = info.objects.map((kind, index) => {
    const position = slots[(index + variant * 4) % slots.length];
    if (!position) throw new Error('Room object position is missing');
    return { id: `room-${kind}-${index + 1}`, kind, position: { ...position } };
  });
  objects.push(
    { id: 'room-power', kind: 'power-switch', position: { x: 10, y: 0 } },
    { id: 'room-extinguisher', kind: 'extinguisher', position: { x: 0, y: 4 } },
  );
  return {
    map: { id: `${prefix}${variant}`, width: 18, height: 10 },
    scenarioId: `room-${theme}`,
    title: info.title,
    objects,
  };
}
