import type { WorldEvent, WorldState } from '@five-people/contracts';

export function measureActivity(
  initialWorld: WorldState,
  events: readonly WorldEvent[],
) {
  const positions = new Map(
    initialWorld.agents.map(({ id, position }) => [id, position]),
  );
  const objects = new Map(
    initialWorld.objects.map(({ id, position }) => [id, position]),
  );
  const lastDecision = new Map<string, number>();
  const intervals = new Map<string, number[]>();
  const decisions = new Map(initialWorld.agents.map(({ id }) => [id, 0]));
  const actionCounts: Record<string, number> = {};
  let movementActions = 0;
  let movementDisplacement = 0;
  let stationaryMoves = 0;

  for (const event of events) {
    if (event.type === 'world.object_added') {
      objects.set(event.payload.object.id, event.payload.object.position);
    } else if (event.type === 'world.object_removed') {
      objects.delete(event.payload.objectId);
    }
    if (event.type === 'world.context_changed') {
      for (const change of event.payload.changes ?? [event.payload.change]) {
        if (change.type === 'add-object')
          objects.set(change.object.id, change.object.position);
        if (change.type === 'remove-object') objects.delete(change.objectId);
      }
    }
    if (event.type !== 'action.applied') continue;
    const { agentId, action } = event.payload;
    if (!decisions.has(agentId)) continue;
    decisions.set(agentId, (decisions.get(agentId) ?? 0) + 1);
    actionCounts[action.type] = (actionCounts[action.type] ?? 0) + 1;
    const time = Date.parse(event.occurredAt);
    const previous = lastDecision.get(agentId);
    if (previous !== undefined) {
      const gaps = intervals.get(agentId) ?? [];
      gaps.push(time - previous);
      intervals.set(agentId, gaps);
    }
    lastDecision.set(agentId, time);
    if (action.type === 'MOVE_TO') {
      movementActions += 1;
      const start = positions.get(agentId);
      if (start) {
        const distance =
          Math.abs(start.x - action.position.x) +
          Math.abs(start.y - action.position.y);
        movementDisplacement += distance;
        if (distance === 0) stationaryMoves += 1;
      }
      positions.set(agentId, action.position);
    } else if (action.type === 'SIT') {
      const position = objects.get(action.objectId);
      if (position) positions.set(agentId, position);
    }
  }

  return {
    actionCounts,
    movementActions,
    stationaryMoves,
    movementDisplacement,
    byAgent: Object.fromEntries(
      initialWorld.agents.map(({ id }) => {
        const gaps = intervals.get(id) ?? [];
        return [
          id,
          {
            decisions: decisions.get(id) ?? 0,
            meanIntervalMs:
              gaps.length === 0
                ? null
                : gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length,
          },
        ];
      }),
    ),
  };
}
