import { validateAgentAction } from '@five-people/agent-engine';
import type {
  PublicSnapshot,
  SuggestionPlanStep,
  WorldEvent,
  WorldState,
} from '@five-people/contracts';
import { applySceneChanges, reduceWorld } from '@five-people/world-engine';

type AppliedStep =
  | { ok: true; state: WorldState; event: WorldEvent; advance: boolean }
  | { ok: false; reason: string };

export function hasAmbiguousAnimalRemoval(
  steps: readonly SuggestionPlanStep[],
  snapshot: PublicSnapshot,
  suggestion: string,
): boolean {
  const genericIds = new Set(
    snapshot.objects
      .filter((object) => object.kind === 'animal')
      .map((object) => object.id),
  );
  const explicitGenericRemoval =
    /^(?:(?:a |an |the |un |una |il |la )?animal(?:s|e|i)? (?:leaves|esce)|remove (?:the |an? )?animal|rimuovi (?:il |un )?animale)[.!?]?$/i.test(
      suggestion.trim(),
    );
  for (const step of steps) {
    if (step.type !== 'scene') continue;
    for (const change of step.changes) {
      if (change.type === 'add-object' && change.object.kind === 'animal')
        genericIds.add(change.object.id);
      if (change.type === 'remove-object' && genericIds.has(change.objectId)) {
        if (!explicitGenericRemoval) return true;
        genericIds.delete(change.objectId);
      }
    }
  }
  return false;
}

export function applySuggestionStep(
  world: WorldState,
  step: SuggestionPlanStep,
  now: Date,
  eventId: string,
): AppliedStep {
  if (step.type === 'scene') {
    try {
      return {
        ok: true,
        ...applySceneChanges(world, step.changes, now, eventId),
        advance: true,
      };
    } catch (error) {
      return {
        ok: false,
        reason:
          error instanceof Error ? error.message : 'Scene validation failed',
      };
    }
  }
  const { agentId, action } = step.command;
  const decision = validateAgentAction(world, agentId, action, now);
  if (decision.reason !== 'accepted')
    return { ok: false, reason: decision.detail ?? decision.reason };
  const advance = JSON.stringify(decision.action) === JSON.stringify(action);
  if (
    !advance &&
    (decision.action.type !== 'MOVE_TO' ||
      !['INTERACT', 'USE_OBJECT', 'SIT', 'SLEEP'].includes(action.type))
  )
    return {
      ok: false,
      reason: 'Requested action cannot be applied as planned',
    };
  const result = reduceWorld(
    world,
    { agentId, action: decision.action },
    now,
    eventId,
    true,
    true,
  );
  return result.ok
    ? { ok: true, state: result.state, event: result.event, advance }
    : { ok: false, reason: result.reason };
}

export function preflightSuggestionPlan(
  world: WorldState,
  steps: readonly SuggestionPlanStep[],
  now: Date,
):
  | { ok: true; state: WorldState; events: WorldEvent[] }
  | { ok: false; reason: string } {
  let state = world;
  const events: WorldEvent[] = [];
  for (const [index, step] of steps.entries()) {
    let applied = applySuggestionStep(state, step, now, `preflight-${index}`);
    if (!applied.ok) return applied;
    state = applied.state;
    events.push(applied.event);
    if (!applied.advance) {
      applied = applySuggestionStep(
        state,
        step,
        now,
        `preflight-${index}-action`,
      );
      if (!applied.ok) return applied;
      if (!applied.advance)
        return { ok: false, reason: 'Unable to reach the requested target' };
      state = applied.state;
      events.push(applied.event);
    }
  }
  return { ok: true, state, events };
}

export function normalizeSuggestionPlan(
  steps: readonly SuggestionPlanStep[],
  sequence: number,
): SuggestionPlanStep[] {
  const objectIds = new Map<string, string>();
  return steps.map((step, index) => {
    if (step.type === 'scene') {
      return {
        type: 'scene',
        changes: step.changes.map((change, changeIndex) => {
          if (change.type === 'add-object') {
            if (change.object.kind === 'other')
              throw new Error('Unsupported scene object');
            if (objectIds.has(change.object.id))
              throw new Error('Duplicate proposed object ID');
            const id = `context-suggestion-${sequence}-${index + 1}-${changeIndex + 1}`;
            objectIds.set(change.object.id, id);
            return { ...change, object: { ...change.object, id } };
          }
          return change.type === 'remove-object'
            ? {
                ...change,
                objectId: objectIds.get(change.objectId) ?? change.objectId,
              }
            : change;
        }),
      };
    }
    const action = step.command.action;
    return action.type === 'USE_OBJECT' || action.type === 'SIT'
      ? {
          ...step,
          command: {
            ...step.command,
            action: {
              ...action,
              objectId: objectIds.get(action.objectId) ?? action.objectId,
            },
          },
        }
      : step;
  });
}
