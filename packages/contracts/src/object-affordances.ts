import type { MapObject, Position } from './index.ts';

export const objectEffects = [
  'interact',
  'restore-power',
  'extinguish-fire',
  'refresh',
  'entertain',
  'exercise',
  'focus',
  'relax',
] as const;
export type ObjectEffect = (typeof objectEffects)[number];

const poweredKinds = new Set<MapObject['kind']>([
  'coffee-machine',
  'kettle',
  'vending-machine',
  'radio',
  'speaker',
  'tv',
  'arcade-machine',
  'treadmill',
  'computer',
  'printer',
  'oven',
  'stove',
  'microwave',
  'toaster',
  'fan',
  'air-conditioner',
  'washing-machine',
  'dryer',
  'lamp',
]);

export function objectAffordance(kind: MapObject['kind']): {
  effect: ObjectEffect;
  requiresPower: boolean;
} {
  const requiresPower = poweredKinds.has(kind);
  if (kind === 'power-switch')
    return { effect: 'restore-power', requiresPower: false };
  if (kind === 'extinguisher')
    return { effect: 'extinguish-fire', requiresPower: false };
  if (
    [
      'refrigerator',
      'cup',
      'coffee-machine',
      'kettle',
      'vending-machine',
      'oven',
      'stove',
      'microwave',
      'toaster',
      'sink',
      'fountain',
    ].includes(kind)
  )
    return {
      effect: 'refresh',
      requiresPower,
    };
  if (
    [
      'radio',
      'speaker',
      'tv',
      'piano',
      'guitar',
      'drums',
      'arcade-machine',
      'dartboard',
      'ball',
    ].includes(kind)
  )
    return {
      effect: 'entertain',
      requiresPower,
    };
  if (
    ['treadmill', 'weights', 'yoga-mat', 'punching-bag', 'bicycle'].includes(
      kind,
    )
  )
    return { effect: 'exercise', requiresPower };
  if (
    ['computer', 'desk', 'book', 'bookshelf', 'whiteboard', 'printer'].includes(
      kind,
    )
  )
    return {
      effect: 'focus',
      requiresPower,
    };
  if (
    [
      'shower',
      'bathtub',
      'cushion',
      'plant',
      'flower-pot',
      'small-plant',
      'tall-plant',
      'fan',
      'air-conditioner',
    ].includes(kind)
  )
    return { effect: 'relax', requiresPower };
  return { effect: 'interact', requiresPower };
}

export function isObjectInRange(actor: Position, object: Position): boolean {
  return Math.abs(actor.x - object.x) + Math.abs(actor.y - object.y) <= 3;
}
