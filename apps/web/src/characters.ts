import type {
  CharacterCondition,
  PublicSnapshot,
  PublicWorldEvent,
} from '@five-people/contracts';

export function describeCondition(condition: CharacterCondition): string {
  const { valence, arousal } = condition.mood;
  const mood =
    valence >= 20
      ? 'positive'
      : valence <= -20
        ? arousal >= 40
          ? 'tense'
          : 'low'
        : arousal >= 45
          ? 'alert'
          : 'calm';
  return `Mood: ${mood} · Rest need: ${Math.round(condition.needs.rest)}/100 · Connection need: ${Math.round(condition.needs.connection)}/100`;
}

export function applyCharacterUpdates(
  agents: PublicSnapshot['agents'],
  event: PublicWorldEvent,
): void {
  if (event.type !== 'action.applied' && event.type !== 'agent.action_hidden')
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
