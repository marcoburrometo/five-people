import type {
  CharacterCondition,
  PublicReflection,
  PublicSnapshot,
  PublicWorldEvent,
} from '@five-people/contracts';
import { getCharacterMood } from '@five-people/game-engine';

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

export function describeCondition(condition: CharacterCondition): string {
  const mood = getCharacterMood(condition);
  return `Mood: ${mood} · Rest need: ${Math.round(condition.needs.rest)}/100 · Connection need: ${Math.round(condition.needs.connection)}/100`;
}

export function applyCharacterUpdates(
  agents: PublicSnapshot['agents'],
  event: PublicWorldEvent,
): void {
  if (
    event.type !== 'action.applied' &&
    event.type !== 'agent.action_hidden' &&
    event.type !== 'world.context_changed'
  )
    return;
  const updates = event.payload.characterUpdates;
  if (!updates) return;
  const byId = new Map(
    updates.map((update) => [update.agentId, update.condition]),
  );
  if (
    byId.size !== agents.length ||
    agents.some((agent) => !byId.has(agent.id))
  ) {
    throw new Error('Character updates do not match the room roster');
  }
  for (const agent of agents) {
    const condition = byId.get(agent.id);
    if (!condition) throw new Error('Character update is missing');
    agent.condition = condition;
  }
}
